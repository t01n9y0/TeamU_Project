import {createCipheriv,createDecipheriv,createHash,randomBytes,randomInt,randomUUID} from 'node:crypto';
import {autoLock,dealOptions,lockHand,revealHands,settlementFor,startRound,viewRound} from '../scorezero/thirteen-engine.mjs';

class GameError extends Error {
  constructor(message,status=400){super(message);this.status=status;}
}

function seal(game,key,scope){
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(scope));
  const data=Buffer.concat([cipher.update(JSON.stringify(game),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64');
}

function unseal(value,key,scope){
  if(!value) return null;
  const data=Buffer.from(value,'base64');
  const cipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
  cipher.setAAD(Buffer.from(scope));
  cipher.setAuthTag(data.subarray(12,28));
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString('utf8'));
}

function scoreRecord(game,room,device,now){
  const pointsPerUnit=game.rules.pointsPerUnit??1;
  const items=game.players.map(({id:playerId})=>({playerId,points:game.result.totals[playerId]*pointsPerUnit}));
  const scoreGeneration=room.scoreGeneration||'';
  const key=JSON.stringify(items.filter(item=>item.points).map(({playerId,points})=>[playerId,points])
    .sort(([a],[b])=>a.localeCompare(b)));
  const id='thirteen-'+game.id;
  return {
    marker:{id,key,at:now,generation:scoreGeneration},
    data:{items,scoreGeneration,createdAtMs:now,createdByDeviceId:device,note:`十三支第 ${game.number} 局｜每注 ${pointsPerUnit} 點`}
  };
}

const gameError=error=>new GameError(error.message);

export function createThirteenService({db,firestore,loadKey}){
  const {collection,doc,getDoc,getDocs,runTransaction,serverTimestamp}=firestore;
  const snapshotData=snapshot=>snapshot.exists()?snapshot.data():null;
  return async function handle(request){
    const headers={'Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8'};
    const json=(data,status=200)=>new Response(JSON.stringify(data),{headers,status});
    if(request.method!=='POST') return json({error:'請使用牌桌開啟十三支'},405);
    try{
      const {code,actor,proof,...input}=await request.json();
      if(typeof code!=='string'||!/^\d{4}$/.test(code)||typeof actor!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(actor)||
        typeof proof!=='string'||!/^[a-f0-9]{64}$/.test(proof)){
        throw new GameError('請從 ScoreZero 房間進入十三支',403);
      }
      const ref=doc(db,'rooms',code);
      const playersRef=collection(db,'rooms',code,'players');
      const actorRef=doc(playersRef,actor);
      const proofHash=createHash('sha256').update(proof).digest('hex');
      const key=await loadKey();
      const apply=async transaction=>{
        const read=target=>transaction?transaction.get(target):getDoc(target);
        const [room,seat]=await Promise.all([read(ref),read(actorRef)]).then(snapshots=>snapshots.map(snapshotData));
        if(!room||room.closed||room.expiresAtMs<=Date.now()) throw new GameError('房間已關閉或逾期',404);
        if(!seat?.playerDeviceId||seat.thirteenProof?.device!==seat.playerDeviceId||seat.thirteenProof?.hash!==proofHash){
          throw new GameError('請用加入房間的裝置開啟十三支',403);
        }
        const owner=actor===room.ownerPlayerId&&seat.playerDeviceId===room.ownerDeviceId;
        const previous=room.thirteen;
        const scope=code+':'+previous?.session;
        let game=unseal(previous?.sealed,key,scope);
        const view=async (table=previous)=>{
          const active=game&&game.stage!=='done';
          const tablePlayers=active?game.players.map(({id,name,bot})=>({id,name,owner:id===room.ownerPlayerId,joined:!bot})):
            (await getDocs(playersRef)).docs.map(snapshot=>({id:snapshot.id,...snapshot.data()}))
              .sort((a,b)=>(a.order||0)-(b.order||0)).map(({id,name,playerDeviceId,thirteenProof})=>({
                id,name,owner:id===room.ownerPlayerId,joined:Boolean(playerDeviceId&&thirteenProof?.device===playerDeviceId)
              }));
          return {revision:table?.revision??0,roomName:room.name,code,owner,tablePlayers,serverNow:Date.now(),
            game:viewRound(game,game?.players.some(player=>player.id===actor&&!player.bot)?actor:null)};
        };
        if(input.type==='read'){
          if(!previous) throw new GameError(room.niuniu?'房間目前正在玩妞妞':'房主尚未開啟十三支',404);
          return view();
        }
        if(['open','deal','forceReveal','settle','cancel'].includes(input.type)&&!owner){
          throw new GameError('只有房主可以執行此操作',403);
        }
        if(room.niuniu) throw new GameError('請先結束房間內的妞妞遊戲');
        let session=previous?.session;
        if(input.type==='open'){
          if(previous) return view();
          session=randomUUID();
        }else{
          if(!previous) throw new GameError('請先開啟十三支');
          if(input.type==='deal'){
            if((input.round??null)!==(game?.id??null)) throw new GameError('這一局已變更',409);
            let options;
            try{options=dealOptions(input,game);}catch(error){throw gameError(error);}
            const ids=options.players;
            if(!Array.isArray(ids)||ids.length<2||ids.length>10||new Set(ids).size!==ids.length||
              ids.some(id=>typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(id))){
              throw new GameError('參賽名單已變更，請重新選擇 2 至 10 位玩家');
            }
            const seats=await Promise.all(ids.map(id=>read(doc(playersRef,id))));
            if(seats.some(seat=>!seat.exists())) throw new GameError('玩家名單已變更，請重新選擇');
            const players=seats.map(snapshot=>{
              const player=snapshot.data();
              return {id:snapshot.id,name:player.name,bot:!player.playerDeviceId||player.thirteenProof?.device!==player.playerDeviceId};
            });
            if(players.every(player=>player.bot)) throw new GameError('至少要有一位玩家進入十三支牌桌');
            if(players.some(player=>player.bot)&&!options.fillBots) throw new GameError('請等玩家進入十三支，或開啟電腦代打');
            try{
              game=startRound(players,options.rules||{},{
                id:randomUUID(),number:(previous.roundNumber??0)+1,randomIndex:randomInt,
                scoreGeneration:room.scoreGeneration||'',fillBots:Boolean(options.fillBots)
              });
            }catch(error){throw gameError(error);}
          }else{
            if(!game||game.id!==input.round) throw new GameError('這一局已變更',409);
            if(input.type==='cancel'){
              if(game.stage==='done') return view();
              game=null;
            }else if(game.stage==='done') return view();
            else if(input.type==='settle'){
              if(game.scoreGeneration!==(room.scoreGeneration||'')) throw new GameError('房間計分已清除，請重新開局');
              const seats=await Promise.all(game.players.map(({id})=>read(doc(playersRef,id))));
              if(seats.some(seat=>!seat.exists())) throw new GameError('玩家名單已變更，請取消本局後重新發牌');
              const record=doc(db,'rooms',code,'records','thirteen-'+game.id);
              const existing=await read(record);
              try{game.result=settlementFor(game);}catch(error){throw gameError(error);}
              game.stage='done';
              if(!existing.exists()){
                const {marker,data}=scoreRecord(game,room,seat.playerDeviceId,Date.now());
                transaction.set(record,{...data,createdAt:serverTimestamp()});
                room.lastScore=marker;
              }
            }else{
              const playing=game.players.some(player=>player.id===actor&&!player.bot);
              if(!playing&&!['forceReveal','expire'].includes(input.type)) throw new GameError('此裝置沒有本局席位',403);
              try{
                if(input.type==='lock') lockHand(game,actor,input.piles);
                else if(input.type==='autoLock'||input.type==='expire'){
                  const seatId=input.type==='autoLock'?actor:null;
                  if(!autoLock(game,seatId,input.piles,Date.now())) return view();
                }else if(input.type==='unlock'&&game.stage==='arrange'){
                  if(game.arrangeEndsAt&&Date.now()>=game.arrangeEndsAt) throw new Error('排牌時間已到');
                  delete game.layouts[actor];
                }
                else if(input.type==='reveal') revealHands(game,[actor],input.pile);
                else if(input.type==='forceReveal'){
                  revealHands(game,input.player==null?game.players.map(player=>player.id):[input.player],input.pile);
                }else throw new Error('本局目前無法執行此操作');
              }catch(error){throw gameError(error);}
            }
          }
        }
        const now=Date.now();
        const table={
          session,revision:Math.max(previous?.revision??0,now)+1,stage:game?.stage??'setup',
          roundNumber:game?.stage==='done'?game.number:previous?.roundNumber??0,sealed:seal(game,key,code+':'+session)
        };
        transaction.update(ref,{thirteen:table,lastActiveAtMs:now,expiresAtMs:now+86400000,
          ...(input.type==='settle'&&room.lastScore?{lastScore:room.lastScore}:{})});
        return view(table);
      };
      return json(await (input.type==='read'?apply(null):runTransaction(db,apply,{maxAttempts:5})));
    }catch(error){
      if(error instanceof GameError) return json({error:error.message},error.status);
      if(error instanceof SyntaxError) return json({error:'操作格式不正確'},400);
      console.error('ScoreZero thirteen:',error.code??error.name);
      return json({error:'十三支同步失敗，請稍後再試'},503);
    }
  };
}
