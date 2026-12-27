export const PILES = ['頭墩', '中墩', '尾墩'];
export const SIZES = [3, 5, 5];
export const SUITS = ['♠','♥','♦','♣'];
export const CARDS_PER_SEAT = 17;
export const CURRENT_SCORING = 'jackpotAlways';
export const RANKS = ['', '', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
export const BONUS = {
  sweep:['打槍',1], homeRun:['全壘打',3], jackpotFive:['彩金五虎將',6], five:['五虎將',5],
  jackpotTriple:['彩金衝三',3], jackpotFour:['彩金鐵支',3], jackpotFull:['彩金葫蘆',1],
  triple:['衝三',1], four:['鐵支',1], straightFlush:['同花順',3]
};
export const defaultBonuses = Object.fromEntries(Object.entries(BONUS).map(([id,[,amount]])=>[id,amount]));
const CARDS_PER_DECK=52;
const CARDS_PER_SUIT=13;
export const MIN_HAND_SIZE=SIZES.reduce((sum,size)=>sum+size,0);
export const MAX_DECKS=4;

export function decksNeeded(count,retainJackpot){
  return Math.ceil((count*CARDS_PER_SEAT+(retainJackpot?0:1))/CARDS_PER_DECK);
}

export function minimumDeck(count,retainJackpot){
  const suitCount=Math.max(SUITS.length,Math.ceil((count*MIN_HAND_SIZE+(retainJackpot?0:1))/CARDS_PER_SUIT));
  return {deckCount:Math.floor(suitCount/SUITS.length),
    supplementalSuits:SUITS.slice(0,suitCount%SUITS.length).map((_,i)=>i)};
}

export function deckCapacity(deckCount,supplementalSuits,retainJackpot,count){
  const total=deckCount*CARDS_PER_DECK+supplementalSuits.length*CARDS_PER_SUIT;
  const available=total-(retainJackpot?0:1);
  return {total,available,handSize:Math.min(CARDS_PER_SEAT,Math.floor(available/count))};
}

export function deckFor(deckCount,supplementalSuits=[]){
  const suits=Array.from({length:deckCount*SUITS.length},(_,i)=>i%SUITS.length).concat(supplementalSuits);
  return suits.flatMap((suit,index)=>Array.from({length:CARDS_PER_SUIT},(_,i)=>({
    id:index*CARDS_PER_SUIT+i,suit,rank:i+2
  })));
}

export function rulesFor(input,count){
  if(!Number.isInteger(count)||count<2||count>10) throw new Error('十三支需要 2 至 10 位玩家');
  const retainJackpot=input.retainJackpot!==false;
  const pointsPerUnit=input.pointsPerUnit??1;
  if(!Number.isInteger(pointsPerUnit)||pointsPerUnit<1||pointsPerUnit>999999){
    throw new Error('每注點數請填寫 1 到 999999 的整數');
  }
  const deckMode=input.deckMode??'auto';
  if(!['auto','custom'].includes(deckMode)) throw new Error('請選擇牌組模式');
  const deckCount=deckMode==='auto'?decksNeeded(count,retainJackpot):input.deckCount;
  const supplementalSuits=deckMode==='auto'?[]:input.supplementalSuits??[];
  if(!Number.isInteger(deckCount)||deckCount<1||deckCount>MAX_DECKS||
    !Array.isArray(supplementalSuits)||new Set(supplementalSuits).size!==supplementalSuits.length||
    supplementalSuits.some(suit=>!Number.isInteger(suit)||suit<0||suit>=SUITS.length)||
    deckCount*SUITS.length+supplementalSuits.length>MAX_DECKS*SUITS.length){
    throw new Error('請選擇 1 至 4 副牌，每種額外花色最多加一組');
  }
  const {handSize}=deckCapacity(deckCount,supplementalSuits,retainJackpot,count);
  if(handSize<MIN_HAND_SIZE){
    throw new Error(`牌池不足。${count} 人每人至少需要 ${MIN_HAND_SIZE} 張牌。`);
  }
  const middleMode=input.middleMode??'double';
  if(!['double','add'].includes(middleMode)) throw new Error('請設定中墩算法');
  const middleExtra=input.middleExtra??0;
  const bonuses={...defaultBonuses};
  for(const key of Object.keys(bonuses)) if(input.bonuses?.[key]!=null) bonuses[key]=input.bonuses[key];
  const middleScores=Object.fromEntries(Object.keys(MIDDLE_TYPES).flatMap(key=>
    input.middleScores?.[key]==null?[]:[[key,input.middleScores[key]]]));
  if([middleExtra,...Object.values(bonuses),...Object.values(middleScores)].some(n=>!Number.isInteger(n)||n<0||n>999)){
    throw new Error('注數請填寫 0 到 999 的整數');
  }
  return {deckMode,deckCount,supplementalSuits:[...supplementalSuits].sort((a,b)=>a-b),handSize,pointsPerUnit,
    retainJackpot,scoring:CURRENT_SCORING,middleMode,middleExtra,middleScores,bonuses};
}

const categories=['散牌','一對','兩對','三條','順子','同花','葫蘆','鐵支','同花順','五虎將'];
const PAIR_FLUSH=5.5;
const middleCategories=['high','pair','twoPair','three','straight','flush','full','four','straightFlush','five'];
export const MIDDLE_TYPES=Object.fromEntries(['jackpotFull','four','jackpotFour','straightFlush','five','jackpotFive']
  .map(id=>[id,BONUS[id][0]]));

export function evaluate(cards,hasPairFlush=true){
  if(cards.length!==3&&cards.length!==5) throw new Error('牌墩張數不正確');
  const descending=cards.map(card=>card.rank).sort((a,b)=>b-a);
  const counts=new Map();
  for(const rank of descending) counts.set(rank,(counts.get(rank)||0)+1);
  const groups=[...counts].sort(([a,an],[b,bn])=>bn-an||b-a);
  const ranks=groups.map(([rank])=>rank);
  const [rank,count]=groups[0];
  const pairs=groups[1]?.[1]===2;
  const five=cards.length===5;
  const flush=five&&cards.every(card=>card.suit===cards[0].suit);
  const straight=five&&counts.size===5?(descending.join()==='14,5,4,3,2'?5:
    descending[0]-descending[4]===4?descending[0]:0):0;
  let value=[0,...descending];
  if(count===5) value=[9,rank];
  else if(flush&&straight) value=[8,straight];
  else if(count===4) value=[7,...ranks];
  else if(five&&count===3&&pairs) value=[6,...ranks];
  else if(hasPairFlush&&flush&&count===2) value=[PAIR_FLUSH,pairs?2:1,...ranks];
  else if(flush) value=[5,...descending];
  else if(straight) value=[4,straight];
  else if(count===3) value=[3,...ranks];
  else if(five&&count===2&&pairs) value=[2,...ranks];
  else if(count===2) value=[1,...ranks];
  const label=value[0]===PAIR_FLUSH?'對子同花':cards.length===3&&count===3?'衝三':categories[value[0]];
  return {value,label};
}

export function compare(left,right){
  for(let i=0;i<Math.max(left.length,right.length);i++){
    const order=Math.sign((left[i]||0)-(right[i]||0));
    if(order) return order;
  }
  return 0;
}

export function checkLayout(piles,hand,hasPairFlush=true){
  if(!Array.isArray(piles)||piles.length!==3||piles.some((pile,i)=>!Array.isArray(pile)||pile.length!==SIZES[i])){
    throw new Error('請排好頭墩 3 張、中墩 5 張、尾墩 5 張');
  }
  const owned=new Map(hand.map(card=>[card.id,card]));
  const ids=piles.flat();
  if(new Set(ids).size!==MIN_HAND_SIZE||ids.some(id=>!owned.has(id))) throw new Error('牌組有重複或不屬於此席位的牌');
  const cards=piles.map(pile=>pile.map(id=>owned.get(id)));
  const values=cards.map(pile=>evaluate(pile,hasPairFlush));
  if(compare(values[0].value,values[1].value)>0) throw new Error('相公：頭墩比中墩大');
  if(compare(values[1].value,values[2].value)>0) throw new Error('相公：中墩比尾墩大');
  return {cards,values};
}

function* choose(cards,count,offset=0,picked=[]){
  if(!count){ yield picked; return; }
  for(let at=offset;at<=cards.length-count;at++){
    yield* choose(cards,count-1,at+1,[...picked,cards[at]]);
  }
}

export function suggest(hand,hasPairFlush=true){
  const ordered=[...hand].sort((a,b)=>a.rank-b.rank||a.suit-b.suit);
  const cards=ordered.length>MIN_HAND_SIZE?[...ordered.slice(0,SIZES[0]),...ordered.slice(-SIZES[1]-SIZES[2])]:ordered;
  const tails=[...choose(cards,5)].map(tail=>({tail,value:evaluate(tail,hasPairFlush).value}));
  tails.sort((a,b)=>compare(b.value,a.value));
  for(const {tail,value:tailValue} of tails){
    const remaining=cards.filter(card=>!tail.includes(card));
    for(const middle of choose(remaining,5)){
      const middleValue=evaluate(middle,hasPairFlush).value;
      if(compare(middleValue,tailValue)>0) continue;
      const front=remaining.filter(card=>!middle.includes(card));
      if(compare(evaluate(front,hasPairFlush).value,middleValue)<=0) return [front,middle,tail].map(pile=>pile.map(card=>card.id));
    }
  }
  throw new Error('無法自動排牌');
}

function jackpotBonus(value,pile,jackpot){
  const [category,rank]=value;
  if(rank!==jackpot) return null;
  if(category===9) return 'jackpotFive';
  if(category===7) return 'jackpotFour';
  if(category===6) return 'jackpotFull';
  if(category===3&&pile===0) return 'jackpotTriple';
  return null;
}

export function handLabel(hand,pile,jackpot){
  const bonus=jackpotBonus(hand.value,pile,jackpot);
  return bonus?BONUS[bonus][0]:hand.label;
}

function regularBonus([category],pile){
  if(category===9) return 'five';
  if(category===8) return 'straightFlush';
  if(category===7) return 'four';
  if(category===3&&pile===0) return 'triple';
  return null;
}

function awardFor(index,value,bonus,rules){
  const basePoint=rules.scoring!=='bonusOnly'&&rules.scoring!==CURRENT_SCORING?1:0;
  if(!basePoint&&!bonus) return 0;
  const base=basePoint+(bonus?rules.bonuses[bonus]:0);
  if(index!==1) return base;
  return rules.middleScores?.[bonus??middleCategories[value[0]]]??
    (rules.middleMode==='double'?base*2:base+rules.middleExtra);
}

function comparePile(index,left,right,layouts,jackpot,rules){
  const a=layouts[left].values[index].value,b=layouts[right].values[index].value;
  const order=compare(a,b);
  const winner=order>0?left:order<0?right:null;
  if(rules.scoring===CURRENT_SCORING){
    const awards=[];
    let score=0;
    for(const [id,value] of [[left,a],[right,b]]){
      const bonus=jackpotBonus(value,index,jackpot.rank)??(winner===id?regularBonus(value,index):null);
      if(!bonus) continue;
      const points=awardFor(index,value,bonus,rules);
      awards.push({id,bonus,points});
      score+=id===left?points:-points;
    }
    return {score,winner,awards};
  }
  if(!order) return {score:0,winner:null,bonus:null};
  const value=order>0?a:b;
  let bonus=jackpotBonus(value,index,jackpot.rank)??regularBonus(value,index);
  // Complete rounds saved before the fixed seventeen-card deal under their original scoring.
  if(bonus==='straightFlush'&&rules.deckCount==null&&rules.extraSuits>0) bonus='extraStraightFlush';
  const score=awardFor(index,value,bonus,rules);
  return {score:score===0?0:score*order,winner,bonus};
}

export function settle(seats,layouts,jackpot,rules){
  const totals=Object.fromEntries(seats.map(({id})=>[id,0]));
  const sweeps=Object.fromEntries(seats.map(({id})=>[id,0]));
  const pairs=[];
  for(const [i,left] of seats.entries()){
    for(const right of seats.slice(i+1)){
      const piles=PILES.map((_,index)=>comparePile(index,left.id,right.id,layouts,jackpot,rules));
      const sweep=piles.every(p=>p.winner===left.id)?left.id:piles.every(p=>p.winner===right.id)?right.id:null;
      if(sweep) sweeps[sweep]++;
      pairs.push({left:left.id,right:right.id,piles,sweep});
    }
  }
  const homeRun=seats.length>2?seats.find(seat=>sweeps[seat.id]===seats.length-1)?.id:null;
  for(const pair of pairs){
    const sign=pair.sweep===pair.left?1:pair.sweep===pair.right?-1:0;
    const isHomeRun=Boolean(homeRun&&homeRun===pair.sweep);
    const sweepBonus=isHomeRun&&rules.scoring===CURRENT_SCORING?0:sign*rules.bonuses.sweep;
    const homeRunBonus=isHomeRun?sign*rules.bonuses.homeRun:0;
    pair.isHomeRun=isHomeRun;
    pair.score=pair.piles.reduce((sum,pile)=>sum+pile.score,0)+sweepBonus+homeRunBonus;
    pair.sweepBonus=sweepBonus;
    pair.homeRunBonus=homeRunBonus;
    totals[pair.left]+=pair.score;
    totals[pair.right]-=pair.score;
  }
  return {totals,pairs,homeRun:homeRun??null};
}

export function dealOptions(input,previous){
  if(previous&&previous.stage!=='done') throw new Error('請先完成或取消本局');
  if(input.again!==true) return input;
  if(!previous||previous.id!==input.round) throw new Error('這一局已變更');
  return {players:previous.players.map(player=>player.id),rules:previous.rules,fillBots:previous.fillBots??true};
}

export function startRound(players,options,{id,number,randomIndex,scoreGeneration='',fillBots=true}){
  const rules=rulesFor(options,players.length);
  const deck=deckFor(rules.deckCount,rules.supplementalSuits);
  for(let i=deck.length-1;i>0;i--){
    const other=randomIndex(i+1);
    [deck[i],deck[other]]=[deck[other],deck[i]];
  }
  const jackpot=deck.pop();
  if(rules.retainJackpot) deck.splice(randomIndex(deck.length+1),0,jackpot);
  const hands=Object.fromEntries(players.map(({id})=>[id,[]]));
  const first=randomIndex(players.length);
  for(let index=0;index<players.length*rules.handSize;index++){
    hands[players[(index+first)%players.length].id].push(deck[index]);
  }
  const layouts={};
  for(const {id} of players.filter(seat=>seat.bot)){
    const ids=suggest(hands[id]);
    layouts[id]={ids,...checkLayout(ids,hands[id])};
  }
  return {id,number,stage:'arrange',players,rules,jackpot,hands,layouts,fillBots,
    revealedPiles:PILES.map(()=>[]),scoreGeneration,result:null};
}

function openedPiles(game){
  return game.revealedPiles??PILES.map(()=>[...(game.revealed??[])]);
}

function activePile(game,opened){
  const unfinished=opened.findIndex(players=>players.length<game.players.length);
  return unfinished===-1?PILES.length-1:unfinished;
}

export function viewRound(game,current){
  if(!game) return null;
  const opened=openedPiles(game);
  const index=activePile(game,opened);
  const own=game.layouts[current];
  const visible=game.stage==='done'?game.result.hands:Object.fromEntries(game.players.flatMap(({id})=>{
    const show=opened.map((players,pile)=>game.stage==='reveal'&&pile<=index&&players.includes(id));
    if(!show.some(Boolean)) return [];
    const {cards,values}=game.layouts[id];
    return [[id,{cards:cards.map((pile,i)=>show[i]?pile:null),values:values.map((value,i)=>show[i]?value:null)}]];
  }));
  return {
    id:game.id,number:game.number,stage:game.stage,rules:game.rules,jackpot:game.jackpot,me:current,fillBots:game.fillBots??true,
    revealPile:index,
    players:game.players.map(({id,name,bot})=>({
      id,name,bot,locked:Boolean(game.layouts[id]),revealed:game.stage==='done'||opened[index].includes(id),
      handSize:game.hands[id].length
    })),
    hand:current?(own?own.cards.flat():game.hands[current]):null,piles:own?.ids??null,
    visible,
    result:game.stage==='done'?game.result:null
  };
}

export function lockHand(game,seatId,ids){
  if(game.stage!=='arrange'||game.layouts[seatId]) return;
  game.layouts[seatId]={ids,...checkLayout(ids,game.hands[seatId],game.rules.scoring===CURRENT_SCORING)};
  if(game.players.every(player=>game.layouts[player.id])) game.stage='reveal';
}

export function revealHands(game,seatIds,pile){
  if(game.stage!=='reveal') throw new Error('請等全員鎖牌後再開牌');
  if(seatIds.some(id=>!game.players.some(player=>player.id===id))) throw new Error('找不到該玩家');
  const opened=openedPiles(game);
  const current=activePile(game,opened);
  if(Number.isInteger(pile)&&pile>=0&&pile<current&&seatIds.every(id=>opened[pile].includes(id))) return;
  if(pile!==current) throw new Error('目前要亮的牌墩已變更');
  game.revealedPiles=opened;
  opened[pile]=[...new Set([...opened[pile],...seatIds])];
}

export function settlementFor(game){
  if(game.stage!=='reveal'||openedPiles(game).some(players=>players.length!==game.players.length)){
    throw new Error('請等全員開牌後再結算');
  }
  const result=settle(game.players,game.layouts,game.jackpot,game.rules);
  const hands=Object.fromEntries(Object.entries(game.layouts).map(([id,{cards,values}])=>[id,{cards,values}]));
  return {...result,hands};
}
