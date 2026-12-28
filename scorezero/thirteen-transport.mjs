import {initializeApp} from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js';
import {collection,doc,getDoc,getDocFromServer,getDocsFromServer,getFirestore,onSnapshot,runTransaction} from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js';
import {firebaseConfig} from './firebase-config.mjs?v=beta21';
import {calculateRoomScores} from './score-totals.mjs?v=beta21';
import {startPresence} from './room-presence.mjs?v=beta21';

const db=getFirestore(initializeApp(firebaseConfig));
const asHex=bytes=>Array.from(bytes,number=>number.toString(16).padStart(2,'0')).join('');
const proofKey='scorezero_thirteen_proof_v1';

function getProof(){
  let proof=localStorage.getItem(proofKey);
  if(!proof){
    proof=asHex(crypto.getRandomValues(new Uint8Array(32)));
    localStorage.setItem(proofKey,proof);
  }
  return proof;
}

export function createTransport(code){
  const ref=doc(db,'rooms',code);
  const seats=collection(ref,'players');
  const lobby='./?room='+encodeURIComponent(code);
  let identity,presence;
  async function connect(){
    const device=localStorage.getItem('scorezero_device_id_beta12');
    const room=(await getDoc(ref)).data();
    if(!room||room.closed) throw new Error('房間已關閉或不存在');
    const actor=room.ownerDeviceId===device?room.ownerPlayerId:
      localStorage.getItem('scorezero_niuniu_seat_'+code)||
      localStorage.getItem('scorezero_player_'+code+'_'+(localStorage.getItem('scorezero_last_nickname')??'').trim());
    if(!actor||!device) throw new Error('請先加入 ScoreZero 房間再開啟十三支');
    const proof=getProof();
    const hash=asHex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(proof))));
    const player=doc(seats,actor);
    await runTransaction(db,async transaction=>{
      const seat=(await transaction.get(player)).data();
      if(!seat||seat.playerDeviceId!==device) throw new Error('請用加入房間的裝置開啟十三支');
      if(seat.thirteenProof?.device===device&&seat.thirteenProof?.hash!==hash){
        throw new Error('本席位已從其他瀏覽器開啟，請以原暱稱重新加入房間');
      }
      if(seat.thirteenProof?.hash!==hash) transaction.update(player,{thirteenProof:{device,hash}});
    });
    presence??=startPresence(()=>player,device);
    void presence.ping();
    return {code,actor,proof};
  }
  async function send(input){
    identity??=connect().catch(error=>{identity=null;throw error;});
    const body={...input,...await identity};
    const response=await fetch('/.netlify/functions/scorezero-thirteen',{
      method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(10000)
    }).catch(error=>{
      if(error.name==='TimeoutError') throw new Error('十三支同步逾時，請稍後再試');
      throw error;
    });
    if((response.headers.get('content-type')??'').includes('application/json')){
      const model=await response.json();
      if(!response.ok) throw new Error(model.error);
      return model;
    }
    throw new Error('十三支服務暫時無法連線');
  }
  function watch(onChange){
    let revision;
    let rosterShape;
    let scheduled;
    let sawTable=false;
    let retryRoom,retrySeats;
    const schedule=()=>{
      clearTimeout(scheduled);
      scheduled=setTimeout(onChange,60);
    };
    const watchRoom=()=>onSnapshot(ref,snapshot=>{
      const room=snapshot.data();
      const marker=room?.thirteen;
      if(!snapshot.metadata.fromCache){
        if((sawTable&&!marker)||!room||room.closed){location.replace(lobby);return;}
        if(marker) sawTable=true;
      }
      if(revision!==marker?.revision){revision=marker?.revision;schedule();}
    },()=>{retryRoom=setTimeout(watchRoom,4000);});
    const watchSeats=()=>onSnapshot(seats,snapshot=>{
      const shape=JSON.stringify(snapshot.docs.map(player=>{
        const {presence,...seat}=player.data();
        return [player.id,seat];
      }));
      if(shape!==rosterShape){rosterShape=shape;schedule();}
    },()=>{retrySeats=setTimeout(watchSeats,4000);});
    watchRoom();
    watchSeats();
    window.addEventListener('online',schedule);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden) schedule();});
    window.addEventListener('pagehide',()=>{clearTimeout(retryRoom);clearTimeout(retrySeats);});
  }
  async function readScores(){
    const [players,records]=await Promise.all([
      getDocsFromServer(seats),getDocsFromServer(collection(ref,'records'))
    ]);
    const room=(await getDocFromServer(ref)).data();
    if(!room||room.closed) throw new Error('房間已關閉或不存在');
    room.rawPlayers=players.docs.map(player=>({...player.data(),id:player.id}));
    room.allRecords=records.docs.map(record=>record.data());
    calculateRoomScores(room);
    return room.players;
  }
  return {send,watch,readScores};
}
