import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js';
import { FieldPath, getFirestore, doc, getDoc, getDocFromServer, getDocs, getDocsFromServer, collection, onSnapshot, serverTimestamp, query, orderBy, writeBatch, runTransaction } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js';

import { newGame, playGame, revealCards, gameView } from './niuniu.js?v=beta21';

import { firebaseConfig } from './firebase-config.mjs?v=beta21';
import { calculateRoomScores as calcScores } from './score-totals.mjs?v=beta21';
import { readPreferences, rememberPreferences } from './score-preferences.mjs?v=beta21';
import { presenceUntil, startPresence } from './room-presence.mjs?v=beta21';

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const VERSION = 'ScoreZero beta21';
const ROOM_VERSIONS = [VERSION, 'ScoreZero beta20', 'ScoreZero beta19', 'ScoreZero beta18', 'ScoreZero beta17', 'ScoreZero beta16', 'ScoreZero beta15', 'ScoreZero beta14', 'ScoreZero beta13', 'ScoreZero beta12'];
const DEVICE_KEY = 'scorezero_device_id_beta12';
const LAST_ROOM_KEY = 'scorezero_last_room_beta12';
const LAST_NICKNAME_KEY = 'scorezero_last_nickname';
const LAST_PLAYER_NAMES_KEY = 'scorezero_last_player_names';
const DEFAULT_PLAYER_COUNT = 3;
const ROOM_LIFETIME = 24 * 60 * 60 * 1000;
const DUPLICATE_SCORE_MS = 5000;
const NETWORK_TIMEOUT_MS = 8000;
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const reduceMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
const displayPreferences=readPreferences('board');
const uid = () => Math.random().toString(36).slice(2, 10);
const deviceId = (() => { let id = localStorage.getItem(DEVICE_KEY); if(!id){ id = uid()+Date.now().toString(36); localStorage.setItem(DEVICE_KEY,id); } return id; })();

let installPromptEvent = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPromptEvent = event;
});

let roomSync;
let state = {
  screen:'home', modal:null, room:null, toast:'', toastType:'', loading:'', bootReady:false,
  createCount:DEFAULT_PLAYER_COUNT, createRoomName:'', createNames:[], createStart:'0', createZero:true,
  joinCodeDirect:'', joinPreviewCode:'', lobbyRooms:[], lobbyLoading:false, lobbyError:false,
  selectedRoomCode:'', selectedPlayers:null, selectedPlayersError:false,
  joinName:localStorage.getItem(LAST_NICKNAME_KEY)||'',
  quickDraft:{}, quickTouched:{}, pendingRecord:null, recordEdit:null, scoreAnimation:null,
  manageDraft:null, changelogOpen:false, refreshing:false, scoreSending:false,
  light:displayPreferences.light===true, awake:displayPreferences.awake===true, wakeLock:null, busy:false
};
const HUMOR_ROOM_NAMES = ['讓子彈飛一會','報告班長能贏','方丈為人小心眼','我是跟著鄉民進來看熱鬧的','我全都要俱樂部','威龍闖天關廳','五百萬才胡牌局','周星馳電影同好會','看好了世界我們只賭這把','一言不合就開賭','懂的都懂交易所','哭啊這樣也能贏','高手在民間廳','我就爛俱樂部','五樓你怎麼看廳','麥當勞歡樂送點','神功護體不怕輸','賭神高進VIP','看我把你阿嬤賣掉','你終究是要輸的','阿姨我不想努力了','看戲不嫌事大廳','教練我想打牌','真香定律體驗館','國家級邊緣人聚會','發大財研究所','歸剛欸吵架所','我就問你怎麼輸','可憐哪沒牌胡','大人的世界好複雜','男同俱樂部','德撲無限梭哈王','悠閒德州邊緣人','屁↗眼↘派↗對↘','屁↗眼↘派↗對↘','屁↗眼↘派↗對↘','屁↗眼↘派↗對↘','屁↗眼↘派↗對↘','屁↗眼↘派↗對↘','屁↗眼↘派↗對↘','屁↗眼↘派↗對↘'];
const DEFAULT_QUICK_VALUES = [100,50,10,5,1];
function randomRoomName(){ return HUMOR_ROOM_NAMES[Math.floor(Math.random()*HUMOR_ROOM_NAMES.length)]; }
function fmt(n){ n = Number(n||0); return (n>0?'+':'') + n; }
function scoreClass(n){ return n>0?'pos':n<0?'neg':'zero'; }
function roomActivity(){ const now=Date.now(); return {lastActiveAtMs:now, expiresAtMs:now+ROOM_LIFETIME}; }

function roomRef(code){ return doc(db,'rooms',code); }
function playersRef(code){ return collection(db,'rooms',code,'players'); }
function recordsRef(code){ return collection(db,'rooms',code,'records'); }
function playerQuery(code){ return query(playersRef(code),orderBy('order','asc')); }
function recordQuery(code){ return query(recordsRef(code),orderBy('createdAtMs','asc')); }
function playerKey(code,name){ return `scorezero_player_${code}_${String(name||'').trim()}`; }
function isOwner(){ return state.room?.ownerDeviceId === deviceId; }
function autoBalanceOn(){ return state.room?.autoBalance !== false; }
function total(){ return (state.room?.players||[]).reduce((a,p)=>a+Number(p.score||0),0); }
let toastTimer;
function toast(t,type=''){
  clearTimeout(toastTimer);
  state.toast=t; state.toastType=type; render();
  toastTimer=setTimeout(()=>{state.toast=''; state.toastType=''; render();},type?1400:2200);
}
function clearSubs(){
  roomSync?.sources.forEach(source=>{
    source.unsubscribe?.();
    clearTimeout(source.retryTimer);
  });
  clearTimeout(roomSync?.reveals.timer);
  clearTimeout(roomSync?.scoreRepairTimer);
  clearTimeout(roomSync?.scoreRetryTimer);
  clearInterval(roomSync?.healthTimer);
  clearTimeout(roomSync?.presenceTimer);
  roomSync?.presence?.stop();
  roomSync=null;
}
async function updateWakeLock(){
  if(state.awake&&state.screen==='room'&&'wakeLock' in navigator && (!state.wakeLock||state.wakeLock.released)){
    const lock=await navigator.wakeLock.request('screen');
    if(state.awake&&state.screen==='room'&&(!state.wakeLock||state.wakeLock.released)) state.wakeLock=lock;
    else await lock.release();
  }else if((!state.awake||state.screen!=='room')&&state.wakeLock){
    await state.wakeLock.release();
    state.wakeLock=null;
  }
}
async function setAwake(on){
  state.awake=on;
  rememberPreferences('board',{awake:on});
  try{
    await updateWakeLock();
  }catch(e){ toast('此瀏覽器不支援螢幕常亮'); }
}

document.addEventListener('visibilitychange', async () => {
  if(document.visibilityState !== 'visible') return;
  void refreshRoom(false,true);
  if(roomSync) scheduleNiuReveals(roomSync);
  void updateWakeLock().catch(()=>{});
});
window.addEventListener('online',()=>{
  void refreshRoom(false,true);
  if(roomSync){
    scheduleNiuReveals(roomSync);
    if(state.pendingRecord?.retryRequested) scheduleScoreRetry(roomSync,state.pendingRecord,0);
  }
});
window.addEventListener('offline',()=>scheduleRoomRender());

let overlayTouchY=null;
document.addEventListener('touchstart',event=>{
  overlayTouchY=event.touches.length===1 && event.target.closest?.('.modal,.niuOverlay')?event.touches[0].clientY:null;
},{passive:true});
document.addEventListener('touchmove',event=>{
  if(overlayTouchY===null || event.touches.length!==1 || !event.cancelable) return;
  const y=event.touches[0].clientY;
  const delta=y-overlayTouchY;
  overlayTouchY=y;
  const viewport=event.target.closest?.('.sheet,.niuOverlay');
  if(!viewport || (delta>0 && viewport.scrollTop<=0) ||
    (delta<0 && viewport.scrollTop+viewport.clientHeight>=viewport.scrollHeight-1)) event.preventDefault();
},{passive:false});

function withNetworkTimeout(promise,message){
  let timer;
  const timeout=new Promise((_,reject)=>{ timer=setTimeout(()=>{
    const error=new Error(message);
    error.code='scorezero-timeout';
    reject(error);
  },NETWORK_TIMEOUT_MS); });
  return Promise.race([promise,timeout]).finally(()=>clearTimeout(timer));
}

function sortQuickValues(values){ return values.filter(Number.isFinite).map(Math.abs).sort((a,b)=>b-a).slice(0,5); }
function quickValues(){ return sortQuickValues(state.room?.quickValues ?? DEFAULT_QUICK_VALUES); }
function quickSettingInputs(){
  const values=state.manageDraft?.quick;
  return Array.from({length:5},(_,i)=>`<input id="quick-set-${i}" data-quick-setting="${i}" type="number" min="0" step="any" inputmode="decimal" aria-label="快捷 ${i+1}" placeholder="快捷 ${i+1}" value="${esc(values?.[i]??'')}">`).join('');
}

async function saveNewRoom(room, players){
  for(let i=0;i<30;i++){
    const code=String(Math.floor(1000+Math.random()*9000));
    const ref=roomRef(code);
    const newRoom={...room,code};
    const created=await runTransaction(db,async transaction=>{
      if((await transaction.get(ref)).exists()) return false;
      transaction.set(ref,newRoom);
      players.forEach(({id,...data})=>transaction.set(doc(playersRef(code),id),data));
      return true;
    });
    if(created) return newRoom;
  }
  throw new Error('房號產生失敗，請再試一次');
}

function subscribeRoom(code, initialData={}, initialPlayers=[]){
  clearSubs();
  const room={...initialData,code,players:[],rawPlayers:initialPlayers,records:[],allRecords:[]};
  calcScores(room);
  Object.assign(state,{room,pendingRecord:null,scoreAnimation:null,scoreSending:false,refreshing:false,manageDraft:null});
  const sync={
    room, committed:new Map(), reveals:{queued:[],sending:[],timer:null,retryDelay:0},
    sources:[
      {ref:roomRef(code),read:getDocFromServer,apply:applyRoomSnapshot},
      {ref:playerQuery(code),read:getDocsFromServer,apply:applyPlayerSnapshot},
      {ref:recordQuery(code),read:getDocsFromServer,apply:applyRecordSnapshot}
    ].map(source=>({...source,revision:0,server:false,retryDelay:1000}))
  };
  roomSync=sync;
  sync.presence=startPresence(()=>{
    const id=roomPlayerId(room);
    return id&&room.rawPlayers.some(player=>player.id===id&&player.playerDeviceId===deviceId)?
      doc(playersRef(code),id):null;
  },deviceId);
  watchRoom(sync);
  void sync.presence.ping();
  void updateWakeLock().catch(()=>{});
  sync.healthTimer=setInterval(()=>{ void checkRoomHealth(sync); },12000);
  localStorage.setItem(LAST_ROOM_KEY,code);
}

function watchRoom(sync){
  for(const source of sync.sources){
    if(source.unsubscribe) continue;
    clearTimeout(source.retryTimer);
    source.retryTimer=null;
    const token=source.watchToken=Symbol();
    source.unsubscribe=onSnapshot(source.ref,{includeMetadataChanges:true},snapshot=>{
      if(roomSync!==sync || source.watchToken!==token) return;
      const cached=snapshot.metadata.fromCache;
      source.connected=!cached;
      if(cached && (source.server || (source===sync.sources[0] && sync.room.version))) return;
      if(!cached){ source.server=true; source.revision++; source.retryDelay=1000; }
      const fingerprint=JSON.stringify(snapshot.docs
        ? snapshot.docs.map(d=>[d.id,d.data()])
        : snapshot.data());
      const confirmed=!cached && !snapshot.metadata.hasPendingWrites;
      if(source.fingerprint===fingerprint && source.confirmed===confirmed) return;
      source.fingerprint=fingerprint;
      source.confirmed=confirmed;
      const message=source.apply(sync,snapshot);
      if(message) toast(message,message==='已提交'?'scoreSaved':'');
      else if(message!==false) scheduleRoomRender();
    },error=>{
      if(roomSync!==sync || source.watchToken!==token) return;
      source.unsubscribe=null;
      source.connected=false;
      source.fingerprint=undefined;
      console.warn('房間即時同步中斷',error);
      scheduleRoomRender();
      source.retryTimer=setTimeout(()=>{
        if(roomSync!==sync) return;
        source.retryTimer=null;
        watchRoom(sync);
      },source.retryDelay);
      source.retryDelay=Math.min(source.retryDelay*2,15000);
    });
  }
}

// A room update carries the ID of the latest committed score. If the
// independent records listener misses it, repair that query automatically.
function scheduleScoreRepair(sync){
  const marker=sync.room.lastScore;
  if(!marker?.id || typeof marker.key!=='string' || (marker.generation||'')!==(sync.room.scoreGeneration||'')) return;
  const record=sync.room.allRecords.find(r=>r.id===marker.id);
  if(record && scoreKey(record.items)===marker.key) return;
  if(sync.scoreRepairTimer) return;
  sync.scoreRepairTimer=setTimeout(async()=>{
    sync.scoreRepairTimer=null;
    if(roomSync!==sync || navigator.onLine===false) return;
    const latest=sync.room.lastScore;
    if(!latest?.id || typeof latest.key!=='string' || (latest.generation||'')!==(sync.room.scoreGeneration||'')) return;
    const local=sync.room.allRecords.find(r=>r.id===latest.id);
    if(local && scoreKey(local.items)===latest.key) return;
    const source=sync.sources[2], revision=source.revision;
    try{
      const snapshot=await withNetworkTimeout(source.read(source.ref),'紀錄讀取逾時');
      if(roomSync!==sync || revision!==source.revision) return;
      sync.scoreRepairDelay=1000;
      source.apply(sync,snapshot);
      scheduleRoomRender();
    }catch(error){
      console.warn('計分補同步失敗',error);
      sync.scoreRepairDelay=Math.min((sync.scoreRepairDelay||300)*2,10000);
      if(roomSync===sync) scheduleScoreRepair(sync);
    }
  },sync.scoreRepairDelay||300);
}

async function checkRoomHealth(sync){
  if(roomSync!==sync || document.visibilityState!=='visible' || navigator.onLine===false || sync.healthChecking || state.refreshing) return;
  sync.healthChecking=true;
  try{
    const source=sync.sources[0], revision=source.revision;
    const snapshot=await withNetworkTimeout(source.read(source.ref),'房間讀取逾時');
    if(roomSync!==sync || revision!==source.revision) return;
    const data=snapshot.data();
    const fingerprint=JSON.stringify(data);
    if(source.fingerprint!==fingerprint || sync.sources.some(s=>!s.connected)){
      await refreshRoom(false,true);
    }else scheduleScoreRepair(sync);
  }catch(error){
    if(roomSync===sync) scheduleRoomRender();
  }finally{ sync.healthChecking=false; }
}

function applyRoomSnapshot(sync,snapshot){
  const data=snapshot.data();
  if(!data || !roomIsActive(data)){
    if(snapshot.metadata.fromCache) return;
    leaveRoom();
    return !data?'房間不存在或已關閉':data.closed?'房間已關閉':'房間已閒置超過 24 小時';
  }
  const wasAuto=autoBalanceOn();
  const generation=sync.room.scoreGeneration||'';
  const previousGame=sync.room.niuniu;
  Object.assign(sync.room,data);
  if(!snapshot.metadata.fromCache&&!snapshot.metadata.hasPendingWrites&&data.ownerDeviceId===deviceId&&
    data.niuniu&&data.niuniu.stage!=='setup'&&
    (previousGame?.stage==='setup'||JSON.stringify(previousGame?.settings)!==JSON.stringify(data.niuniu.settings))){
    rememberNiuSettings(data.niuniu);
  }
  if(sameRevealRound(previousGame,data.niuniu)) sync.room.niuniu=mergeOpenCards(data.niuniu,previousGame);
  if(generation!==(data.scoreGeneration||'')){
    sync.committed.clear();
    state.quickDraft={}; state.quickTouched={}; state.pendingRecord=null; state.recordEdit=null;
    state.scoreSending=false;
    if(['confirmScore','editRecord'].includes(state.modal)) state.modal=null;
  }else if(wasAuto!==autoBalanceOn()) autoFillQuick();
  calcScores(sync.room);
  scheduleScoreRepair(sync);
}

function applyPlayerSnapshot(sync,snapshot){
  if(snapshot.metadata.fromCache && sync.room.rawPlayers.length && !snapshot.size) return;
  const rawPlayers=snapshot.docs.map(d=>({id:d.id,...d.data({serverTimestamps:'previous'})}));
  const shape=JSON.stringify(rawPlayers.map(({presence,...player})=>player));
  sync.room.rawPlayers=rawPlayers;
  void sync.presence.ping();
  if(sync.playerShape===shape){
    paintPresence(sync);
    return false;
  }
  sync.playerShape=shape;
  calcScores(sync.room);
  autoFillQuick();
}

function updateRoomRecords(sync,records){
  const {room}=sync;
  const previousScores=new Map(room.players.map(p=>[p.id,p.score]));
  const previousSum=total();
  const previousIds=new Set(room.records.map(r=>r.id));
  room.allRecords=records.sort((a,b)=>a.createdAtMs-b.createdAtMs||a.id.localeCompare(b.id));
  calcScores(room);
  if(room.recordsReady && room.records.some(r=>!previousIds.has(r.id))){
    const from=new Map(room.players.filter(p=>previousScores.has(p.id) && previousScores.get(p.id)!==p.score)
      .map(p=>[p.id,{start:previousScores.get(p.id),end:p.score}]));
    if(previousSum!==total()) from.set('sum',{start:previousSum,end:total()});
    if(from.size) state.scoreAnimation={from,started:performance.now()};
  }
  room.recordsReady=true;
}

function applyRecordSnapshot(sync,snapshot){
  const records=snapshot.docs.map(d=>({id:d.id,...d.data()}));
  const ids=new Set(records.map(r=>r.id));
  if(!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites){
    for(const id of ids) sync.committed.delete(id);
  }
  updateRoomRecords(sync,records.concat([...sync.committed.values()].filter(r=>!ids.has(r.id))));
  const latest=sync.room.lastScore;
  if(!latest || sync.room.allRecords.some(r=>r.id===latest.id && scoreKey(r.items)===latest.key)) sync.scoreRepairDelay=0;
  if(!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites && ids.has(state.pendingRecord?.id)){
    finishScore(state.pendingRecord);
  }
  scheduleScoreRepair(sync);
}

async function refreshRoom(manual=false,restart=false){
  const sync=roomSync;
  if(!sync || state.refreshing) return;
  const previous=manual?new Map([['sum',total()],...sync.room.players.map(p=>[p.id,p.score])]):null;
  state.refreshing=true;
  if(manual) render();
  if(manual || restart){
    for(const source of sync.sources){
      source.watchToken=null;
      source.unsubscribe?.();
      source.unsubscribe=null;
      source.fingerprint=undefined;
      source.connected=false;
    }
  }
  watchRoom(sync);
  const revisions=sync.sources.map(source=>source.revision);
  const results=await Promise.allSettled(sync.sources.map(source=>
    withNetworkTimeout(source.read(source.ref),'讀取逾時')
  ));
  if(roomSync!==sync) return;
  state.refreshing=false;
  let message;
  for(const [i,result] of results.entries()){
    const source=sync.sources[i];
    if(result.status!=='fulfilled' || revisions[i]!==source.revision) continue;
    source.server=true;
    source.connected=true;
    message=source.apply(sync,result.value)||message;
    if(roomSync!==sync) break;
  }
  if(message) toast(message);
  else if(manual){
    const complete=results.every(result=>result.status==='fulfilled');
    if(complete){
      const values=[['sum',total()],...sync.room.players.map(p=>[p.id,p.score])];
      state.scoreAnimation={from:new Map(values.map(([id,end])=>[id,{start:previous.get(id)??end,end}])),started:performance.now(),flip:true};
    }
    toast(complete?'已重新載入房間與分數':'部分資料未能載入，請確認連線後再試');
  }
  else scheduleRoomRender();
}

function leaveRoom(){
  clearSubs();
  crownCount=0; clearTimeout(crownTimer);
  Object.assign(state,{
    screen:'home',room:null,modal:null,pendingRecord:null,recordEdit:null,scoreAnimation:null,
    manageDraft:null,refreshing:false,scoreSending:false,changelogOpen:false
  });
  void updateWakeLock().catch(()=>{});
}

function move(element,keyframes,duration,delay=0){
  if(!reduceMotion.matches) element?.animate?.(keyframes,{duration,delay,easing:'ease-out',fill:'backwards'});
}

const appear=[{opacity:.35,transform:'translateY(8px)'},{opacity:1,transform:'translateY(0)'}];

function paintPresence(sync=roomSync){
  if(!sync||sync!==roomSync) return;
  clearTimeout(sync.presenceTimer);
  const now=Date.now();
  const online=new Map(sync.room.rawPlayers.flatMap(player=>{
    const until=presenceUntil(player);
    return until>now?[[player.id,until]]:[];
  }));
  const shown=new Set();
  for(const badge of $$('[data-presence-player]')){
    const id=badge.dataset.presencePlayer;
    badge.hidden=!online.has(id);
    if(!badge.hidden) shown.add(id);
    if(!badge.hidden&&!sync.onlineSeats?.has(id)){
      move(badge,[{opacity:0,transform:'scale(.76)'},{opacity:1,transform:'scale(1.13)'},{opacity:1,transform:'scale(1)'}],420);
      move(badge.closest('.player'),[{backgroundColor:'#27ea8240'},{backgroundColor:'transparent'}],700);
    }
  }
  sync.onlineSeats=shown;
  if(online.size) sync.presenceTimer=setTimeout(()=>paintPresence(sync),Math.min(...online.values())-now+15);
}


let roomRenderFrame=0;
let pressingButton=false;
let renderAfterPress=false;
function scheduleRoomRender(){
  if(roomRenderFrame) return;
  roomRenderFrame=requestAnimationFrame(()=>{
    roomRenderFrame=0;
    render();
  });
}
document.addEventListener('pointerdown',event=>{
  if(event.target.closest?.('button')) pressingButton=true;
},true);
function releaseButton(){
  pressingButton=false;
  if(renderAfterPress){ renderAfterPress=false; scheduleRoomRender(); }
}
document.addEventListener('pointerup',releaseButton,true);
document.addEventListener('pointercancel',releaseButton,true);
window.addEventListener('blur',releaseButton);

// During a reveal round, keep the actual card buttons in the DOM. A remote
// player's flip or a metadata notification must not replace a touched card.
function patchRevealNode(current,next){
  if(current.nodeType!==next.nodeType || current.nodeName!==next.nodeName){
    current.replaceWith(next.cloneNode(true));
    return;
  }
  if(current.nodeType!==Node.ELEMENT_NODE){
    if(current.nodeValue!==next.nodeValue) current.nodeValue=next.nodeValue;
    return;
  }
  const turn=current.matches('button.playingcard.back')&&next.matches('button.playingcard:not(.back)');
  for(const attr of [...current.attributes]) if(!next.hasAttribute(attr.name)) current.removeAttribute(attr.name);
  for(const attr of next.attributes) if(current.getAttribute(attr.name)!==attr.value) current.setAttribute(attr.name,attr.value);
  const oldChildren=[...current.childNodes], newChildren=[...next.childNodes];
  for(let i=0;i<newChildren.length;i++){
    if(oldChildren[i]) patchRevealNode(oldChildren[i],newChildren[i]);
    else current.append(newChildren[i].cloneNode(true));
  }
  for(const old of oldChildren.slice(newChildren.length)) old.remove();
  if(turn) move(current,[{transform:'perspective(350px) rotateY(-78deg)',opacity:.45},{transform:'none',opacity:1}],290);
}

function render(){
  if(!state.bootReady){ return; }
  if(pressingButton){ renderAfterPress=true; return; }
  const focusedInput=document.activeElement?.closest?.('#app input[id]');
  const selection=focusedInput && [focusedInput.id,focusedInput.selectionStart,focusedInput.selectionEnd];
  const oldModal=$('.modal')?.dataset.modal;
  const sheetScroll=oldModal===state.modal ? $('.sheet')?.scrollTop : 0;
  const game=state.screen==='room' ? displayedNiuGame(roomSync) : null;
  const oldOverlay=$('.niuOverlay');
  const keepOverlay=!!game && oldOverlay?.dataset.niuSession===game.session && oldOverlay?.dataset.niuStage===game.stage;
  const niuScroll=keepOverlay?oldOverlay.scrollTop:0;
  const wrap=game?' inert':'';
  document.body.classList.toggle('light',state.light);
  document.body.classList.toggle('overlayOpen',Boolean(game||state.modal));
  const html=`<div class="wrap"${wrap}>${views[state.screen]()}</div>${state.toast?`<div class="toast ${state.toastType||''}" role="status">${esc(state.toast)}</div>`:''}${!game&&state.modal?modals[state.modal]():''}${game?gameView(game,roomPlayerId(state.room),isOwner(),esc,fmt):''}${state.loading?loadingView(state.loading):''}`;
  const appRoot=$('#app');
  if(keepOverlay && game.stage==='reveal' && oldOverlay.dataset.niuRound===String(game.round)){
    const template=document.createElement('template');
    template.innerHTML=html;
    const nextOverlay=template.content.querySelector('.niuOverlay');
    patchRevealNode(oldOverlay,nextOverlay);
    for(const node of [...appRoot.children]) if(node!==oldOverlay) node.remove();
    for(const node of [...template.content.children]){
      if(node===nextOverlay) continue;
      if(node.classList.contains('loadingLayer')) appRoot.append(node);
      else appRoot.insertBefore(node,oldOverlay);
    }
  }else appRoot.innerHTML=html;
  const modal=$('.modal');
  if(modal) modal.dataset.modal=state.modal;
  if(modal&&oldModal!==state.modal) move(modal.querySelector('.sheet'),appear,240);
  if(game&&!keepOverlay){
    move($('.niuOverlay .dialog'),appear,240);
    if(game.stage==='reveal') $$('.niuOverlay .playingcard').forEach((card,index)=>
      move(card,appear,245,Math.min(index,12)*17));
  }
  bind();
  bindEntranceArtwork();
  $$('[data-niu-action]').forEach(button=>button.onclick=()=>niuAction(button.dataset.niuAction));
  if(game) bindNiuniu(keepOverlay?oldOverlay:null,niuScroll);
  if(selection){
    const input=document.getElementById(selection[0]);
    input?.focus({preventScroll:true});
    if(selection[1]!==null) input?.setSelectionRange(selection[1],selection[2]);
  }
  if(sheetScroll && $('.sheet')) $('.sheet').scrollTop=sheetScroll;
  animateScores();
  paintPresence();
}
function loadingView(text){ return `<div class="loadingLayer"><div class="loadingBox"><div class="loaderText">LOADING...</div><div class="loaderBar"><span></span></div><div class="loadingSub">${esc(text)}</div></div></div>`; }
function setLoading(text){ state.loading=text||''; render(); }

let scoreFrame;
function animateScores(){
  cancelAnimationFrame(scoreFrame);
  const animation=state.scoreAnimation;
  if(!animation) return;
  if(window.matchMedia('(prefers-reduced-motion: reduce)').matches){ state.scoreAnimation=null; return; }
  const duration=animation.flip?520:680;
  const targets=$$('[data-score-value]').filter(el=>animation.from.has(el.dataset.scoreValue));
  function draw(now){
    const elapsed=Math.max(0,now-animation.started);
    const progress=Math.min(1,elapsed/duration);
    const eased=1-(1-progress)**3;
    targets.forEach(el=>{
      const {start,end}=animation.from.get(el.dataset.scoreValue);
      if(animation.flip){
        const outgoing=progress<0.5;
        const angle=outgoing?progress*-160:(1-progress)*160;
        el.textContent=fmt(outgoing?start:end);
        el.style.transform=progress===1?'':`perspective(180px) rotateX(${angle}deg)`;
        el.style.opacity=progress===1?'':String(1-0.34*Math.sin(Math.PI*progress));
        return;
      }
      const value=progress===1 ? end : Math.round(start+(end-start)*eased);
      el.textContent=fmt(value);
      el.style.transform=progress===1 ? '' : `scale(${1+0.18*Math.sin(Math.PI*progress)**2})`;
    });
    if(progress<1) scoreFrame=requestAnimationFrame(draw);
    else if(state.scoreAnimation===animation) state.scoreAnimation=null;
  }
  draw(performance.now());
}

const entranceArtwork = [
  {src:'tribute.webp?v=2', alt:'PTT 看板字元風的光頭哥哥畫像', width:384, height:384, title:'光頭哥哥', caption:'致敬光頭哥哥林俊傑'},
  {src:'poker-portrait.webp', alt:'PTT 看板字元風的海棠小姐持牌畫像', width:768, height:541, title:'海棠小姐', caption:''}
];
function randomEntranceSlide(exclude){
  const candidates=entranceArtwork.map((_,i)=>i).filter(i=>i!==exclude);
  return candidates[Math.floor(Math.random()*candidates.length)];
}
let entranceSlide = randomEntranceSlide();
function entranceArtworkLabel(){
  return `入口看板：${entranceArtwork[entranceSlide].title}，點選換圖`;
}
function entranceArtworkView(){
  return `<button class="intro classic entranceArtwork" type="button" id="entranceArtwork" aria-label="${entranceArtworkLabel()}">
    <span class="entranceArtworkStage">${entranceArtwork.map((art,i)=>`<img data-entrance-image="${i}" src="${art.src}" alt="${art.alt}" width="${art.width}" height="${art.height}" ${i===entranceSlide?'':'hidden'}>`).join('')}</span>
    <span class="entranceArtworkCaption">${entranceArtwork[entranceSlide].caption}</span>
  </button>`;
}
function bindEntranceArtwork(){
  const tile=$('#entranceArtwork');
  if(!tile) return;
  tile.onclick=()=>{
    entranceSlide=randomEntranceSlide(entranceSlide);
    tile.querySelectorAll('[data-entrance-image]').forEach((image,i)=>{image.hidden=i!==entranceSlide;});
    tile.querySelector('.entranceArtworkCaption').textContent=entranceArtwork[entranceSlide].caption;
    tile.setAttribute('aria-label',entranceArtworkLabel());
  };
}

const RELEASES = [
  ['beta21','記住三種玩法的上次設定。計分頁顯示玩家在線狀態，十三支倒數固定於頂部，並新增入桌與亮牌動畫。'],
  ['beta20','修正十三支中墩與尾墩的彩金三條，新增排牌倒數與查分，並改進建議排牌。'],
  ['beta19','房主連點皇冠六下可選十三支或妞妞。十三支可設定每注點數，結算自動計入記分板。'],
  ['beta18','改善多裝置計分同步、斷線自動恢復、妞妞開牌及失敗重送。'],
  ['beta17','調整玩家管理與房主轉移，重新載入時分數會翻動。改善視窗捲動及妞妞開牌反應。'],
  ['beta16','改善送分與分數同步，新增房內重新整理。5 秒內防止重複送出相同分數。全房玩家可調整快速鍵，儲存後自動排序。房主可在玩家管理中轉移權限。'],
  ['beta15','妞妞顯示最大牌與比牌結果，無妞改稱無點。'],
  ['beta14','新增多人同步的妞妞玩法。'],
  ['beta13','改善加入房間，記住玩家暱稱，加入計分預覽與分數動畫。'],
  ['beta12','新增快速計分、自動補差額、螢幕常亮與歷史紀錄編輯。']
];

const views = {
  home(){ const last=localStorage.getItem(LAST_ROOM_KEY)||''; return `<div class="hero"><div class="brand">ScoreZero 撲克記分板</div><div class="version">本次版本 ${VERSION}</div></div><div class="homeButtons"><button data-act="createSetup">建立房間</button><button class="secondary" data-act="joinSetup">加入房間</button>${last?`<button class="secondary wide" data-act="returnRoom">返回房間 ${esc(last)}</button>`:''}<button class="secondary wide" data-act="installApp">📲 加入手機主畫面</button></div><details id="changelog" class="card changelog" ${state.changelogOpen?'open':''}><summary>更新日誌</summary><ol>${RELEASES.map(([version,notes])=>`<li><strong>${version}</strong><p>${notes}</p></li>`).join('')}</ol></details>${entranceArtworkView()}`; },
  room(){
    const r = state.room;
    if(!r) return `<div class="hero"><div class="brand">載入中...</div></div>`;
    const sum = total();
    const ownerBadge = isOwner()?'<button class="pill crownTrigger" data-niu-action="crown" aria-label="房主皇冠">👑 房主</button>':'<span class="pill">玩家</span>';
    const invited=r.ownerTransfer && !isOwner() && roomPlayerId(r)===r.ownerTransfer.playerId;
    return `<div class="topbar"><div><button class="roomTitleBtn" ${isOwner()?'data-act="editRoomName" title="點擊修改房名"':''}>${esc(r.name||'記分房')}${isOwner()?' <span>✏️</span>':''}</button><div class="sub">房號 ${r.code}　${ownerBadge}</div></div><div class="topbarActions"><button class="small reloadRoom" data-act="refreshRoom" ${state.refreshing?'disabled':''}>${state.refreshing?'載入中…':'重新載入'}</button><button class="small roomLobby" data-act="home">返回大廳</button></div></div>
    ${invited?'<div class="card ownerInvite"><span>房主邀請你接任</span><button class="small" data-act="acceptOwner">接任房主</button></div>':''}
    ${r.thirteen?`<div class="card ownerInvite"><span>十三支牌桌</span><button class="small" data-act="resumeThirteen">${r.thirteen.stage==='done'?'查看十三支結算':'進入十三支'}</button></div>`:''}
    <div class="card scoreCard"><div class="scoreHead"><div class="scoreTitleLine"><h3>目前分數</h3><div class="scoreSumMini ${sum===0?'sumGood':'sumBad'}">總和 <span data-score-value="sum">${fmt(sum)}</span></div></div><span class="pill">${r.players.length} 位玩家</span></div>${[...r.players].sort((a,b)=>b.score-a.score).map(p=>`<div class="player"><div class="pname"><div class="player-name-line"><span>${esc(p.name)}</span><span class="online-badge" data-presence-player="${esc(p.id)}" aria-label="在線" hidden>online</span></div><div class="sub">起始 ${p.startScore||0}</div></div><div class="pscore ${scoreClass(p.score)}" data-score-value="${esc(p.id)}">${fmt(p.score)}</div></div>`).join('')}</div>
    <div class="card"><div class="quickHead"><h3>快速計分</h3>${isOwner()?`<button class="secondary small" data-act="toggleAutoBalance" aria-pressed="${autoBalanceOn()}">自動計算：${autoBalanceOn()?'開啟':'關閉'}</button>`:''}</div><div class="quickRows">${r.players.map(p=>quickRow(p)).join('')}</div><button style="width:100%" data-act="submitQuick">提交</button><button style="width:100%;margin-top:8px" class="secondary" data-act="clearQuick">清空快速計分</button></div>
    <div class="card bottomActions"><button class="secondary" data-act="openPlayers">玩家</button><button class="secondary" data-act="openHistory">紀錄</button><button class="secondary" data-act="toggleAwake">${state.awake?'關閉常亮':'螢幕常亮'}</button><button class="secondary" data-act="toggleLight">${state.light?'關燈':'開燈'}</button>${isOwner()?'<button class="danger" data-act="clearRoomRecords">清除本局</button><button class="danger" data-act="closeRoom">關閉房間</button>':''}</div>`;
  }
};

function quickRow(p){
  const v=state.quickDraft[p.id] ?? '';
  const auto=autoBalanceOn() && !state.quickTouched[p.id] && v!=='';
  const vals = quickValues();
  const row=(sign,kind)=>`<div class="qButtonRow" style="--quick-columns:${vals.length}">${vals.map(n=>{ const value=n*sign; return `<button class="qbtn ${kind}" data-qadd="${value}" data-pid="${esc(p.id)}">${value}</button>`; }).join('')}</div>`;
  return `<div class="quickRow"><div class="qName">${esc(p.name)} <span class="pill" data-qauto="${esc(p.id)}" ${auto?'':'hidden'}>自動</span></div><input id="quick-${esc(p.id)}" class="qInput" data-qplayer="${esc(p.id)}" aria-label="${esc(p.name)} 快速計分" type="text" inputmode="decimal" value="${esc(v)}" placeholder="分數">${vals.length?`<div class="qBtns">${row(1,'plus')}${row(-1,'minus')}</div>`:''}</div>`;
}

const modals = {
  games(){ return `<div class="modal"><div class="sheet"><div class="sheetHead"><h2>選擇遊戲</h2><button class="secondary closeX" data-act="closeModal" aria-label="關閉">×</button></div>
    <div class="grid"><button data-act="startThirteen">十三支</button><button class="secondary" data-act="startNiuniu">妞妞</button></div></div></div>`; },
  install(){ return `<div class="modal"><div class="sheet"><h2>加入手機主畫面</h2><div class="installSplash"><div class="splashIcon">♠</div><div><b>ScoreZero 撲克記分板</b><p>安裝後可像 App 一樣從手機桌面開啟。</p></div></div><div class="intro classic"><p>iPhone：請用 Safari 開啟，點下方分享按鈕，選「加入主畫面」。</p><p>Android：若瀏覽器跳出安裝提示，按「安裝」即可；也可從瀏覽器選單加入主畫面。</p><p class="muted">請將 icon.png 放在網站根目錄，路徑為 <code>scorezero/icon.png</code> 或部署後同層的 <code>icon.png</code>。</p></div><div class="grid"><button data-act="shareApp">分享</button><button class="secondary" data-act="closeModal">確定</button></div></div></div>`; },
  create(){ return `<div class="modal"><div class="sheet"><h2>建立房間</h2><div class="field"><label for="roomName">房間名稱</label><input id="roomName" value="${esc(state.createRoomName)}"></div><div class="field"><label>玩家數量</label><div class="counter"><button class="secondary" data-act="decCount" aria-label="減少玩家">－</button><strong>${state.createCount}</strong><button class="secondary" data-act="incCount" aria-label="增加玩家">＋</button></div></div><div class="nameInputs">${createNameInputs()}</div><div class="field"><label for="start">起始點數</label><input id="start" type="number" value="${esc(state.createStart)}" inputmode="numeric"></div><label class="check"><input id="zero" type="checkbox" ${state.createZero?'checked':''}> 開啟總和歸零檢查</label><div class="grid"><button data-act="createRoom">建立</button><button class="secondary" data-act="closeModal">取消</button></div></div></div>`; },
  join(){ return `<div class="modal"><div class="sheet joinSheet"><h2>加入房間</h2><div class="field"><label for="joinName">你的暱稱</label><input id="joinName" placeholder="先輸入暱稱" value="${esc(state.joinName)}"></div><div id="joinLobby">${joinLobbyHtml()}</div><div class="grid"><button data-act="loadRooms" ${state.lobbyLoading?'disabled':''}>查詢目前房間</button><button class="secondary" data-act="closeModal">取消</button></div></div></div>`; },
  add(){ const r=state.room; return `<div class="modal"><div class="sheet"><h2>新增紀錄</h2>${r.players.map(p=>`<div class="field"><label>${esc(p.name)}</label><input data-player="${p.id}" type="text" inputmode="decimal" value="0"></div>`).join('')}<div class="field"><label>備註</label><input id="note" placeholder="可不填"></div><div class="grid"><button data-act="submitRecord">送出</button><button class="secondary" data-act="closeModal">取消</button></div></div></div>`; },
  players(){
    const {room,manageDraft:draft}=state;
    const owner=isOwner();
    const playerRows=room.players.map(p=>{
      const id=esc(p.id);
      const ownSeat=p.id===room.ownerPlayerId;
      const invited=room.ownerTransfer?.playerId===p.id;
      return `<div class="managedPlayer">
        <input id="name-${id}" data-name="${id}" aria-label="${esc(p.name)} 暱稱" value="${esc(owner?draft.players[p.id]??p.name:p.name)}" ${owner?'':'disabled'}>
        ${ownSeat?'<span class="pill">房主</span>':owner?`<div class="playerActions">${invited?'<button class="secondary small" data-act="cancelOwner">取消轉移</button>':`<button class="secondary small" data-transfer="${id}">轉移房主</button>`}<button class="danger small" data-remplayer="${id}">移除</button></div>`:''}
      </div>`;
    }).join('');
    return `<div class="modal"><div class="sheet"><div class="sheetHead"><h2>玩家管理</h2><button class="secondary closeX" data-act="closeModal" aria-label="關閉">×</button></div>
      ${playerRows}
      ${owner?`<div class="playerEdit"><input id="newPlayer" placeholder="新增玩家暱稱" value="${esc(draft.newName)}"><input id="newStart" aria-label="新增玩家起始分數" placeholder="起始分數" type="number" step="any" inputmode="decimal" value="${esc(draft.newStart)}"></div><button class="manageSave" data-act="savePlayers">儲存玩家</button>`:''}
      <div class="divider"></div><h3>快速鍵設定</h3>
      <div class="quickSettingGrid">${quickSettingInputs()}</div><button class="manageSave" data-act="saveQuickSettings">儲存快速鍵</button>
    </div></div>`;
  },
  history(){ const r=state.room; return `<div class="modal"><div class="sheet"><div class="sheetHead"><h2>歷史紀錄</h2><button class="secondary closeX" data-act="closeModal">×</button></div>${r.records.length?[...r.records].reverse().map((rec,i)=>`<div class="historyItem"><div class="histTop"><span>第 ${r.records.length-i} 筆｜${time(rec.createdAtMs)}</span><div>${isOwner()?`<button class="secondary small" data-editrec="${rec.id}">修改</button><button class="danger small" data-delrec="${rec.id}">刪除</button>`:''}</div></div><div class="changes">${(rec.items||[]).map(it=>`${esc(r.players.find(p=>p.id===it.playerId)?.name||'玩家')} ${fmt(it.points)}`).join('　')}</div>${rec.note?`<div class="sub">${esc(rec.note)}</div>`:''}</div>`).join(''):'<p class="muted">尚無紀錄</p>'}<button class="secondary" style="width:100%" data-act="closeModal">關閉</button></div></div>`; },
  editRecord(){
    const edit=state.recordEdit;
    if(!edit) return '';
    return `<div class="modal"><div class="sheet"><h2>修改紀錄</h2>${state.room.players.map(p=>`<div class="field"><label for="edit-${esc(p.id)}">${esc(p.name)}</label><div class="signedInput"><input id="edit-${esc(p.id)}" data-editplayer="${esc(p.id)}" type="text" inputmode="decimal" value="${esc(edit.points[p.id]??'0')}"><button class="secondary" data-edit-sign="${esc(p.id)}" aria-label="${esc(p.name)} 切換正負號">±</button></div></div>`).join('')}<div class="field"><label for="editNote">備註</label><input id="editNote" value="${esc(edit.note)}"></div><div class="grid"><button data-act="saveRecordEdit">儲存</button><button class="secondary" data-act="openHistory">取消</button></div></div></div>`;
  },
  confirmScore(){
    const pending=state.pendingRecord;
    if(!pending) return '';
    const changes=new Map(pending.items.map(item=>[item.playerId,item.points]));
    const rows=[...state.room.players].sort((a,b)=>b.score-a.score).map(p=>{
      const delta=changes.get(p.id)||0;
      return `<div class="confirmScoreRow"><strong>${esc(p.name)}</strong><span>${fmt(p.score)}</span><span class="${scoreClass(delta)}">${fmt(delta)}</span><b>${fmt(p.score+delta)}</b></div>`;
    }).join('');
    return `<div class="modal confirmScoreModal"><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="confirmScoreTitle"><h2 id="confirmScoreTitle">確認本次計分</h2><div class="confirmScoreRow confirmScoreHead"><span>玩家</span><span>目前分數</span><span>增減</span><span>確認後</span></div>${rows}<div class="grid"><button data-act="confirmScore" ${state.scoreSending?'disabled':''}>${state.scoreSending?'送出中…':'確認送出'}</button><button class="secondary" data-act="closeModal" ${state.scoreSending?'disabled':''}>返回修改</button></div></div></div>`;
  }
};


function roomIsActive(room){
  const now=Date.now();
  return !room.closed && (!room.expiresAtMs || now<=Number(room.expiresAtMs)) &&
    (!room.lastActiveAtMs || now-Number(room.lastActiveAtMs)<=ROOM_LIFETIME);
}
function isOwnerName(room, players, name){
  return String(room.ownerName||'').trim()===name ||
    players.some(p=>p.id===room.ownerPlayerId && String(p.name||'').trim()===name);
}
function joinLobbyHtml(){
  const selected=state.lobbyRooms.find(r=>r.code===state.selectedRoomCode);
  const list=state.lobbyLoading ? '<div class="preview">查詢房間中…</div>' :
    state.lobbyError ? '<div class="preview muted">房間列表讀取失敗，請重新查詢。</div>' :
    state.lobbyRooms.length ? state.lobbyRooms.map(r=>`<button class="roomPreviewCard ${r===selected?'selected':''}" data-roompick="${esc(r.code)}" aria-pressed="${r===selected}"><b>${esc(r.name||'記分房')}</b><span>房主：${esc(r.ownerName||'未知')}${r.playerCount===null?'':`｜${r.playerCount} 人`}｜閒置 ${idleText(r.lastActiveAtMs)}</span></button>`).join('') :
    '<div class="preview muted">目前沒有可加入的房間。</div>';
  const direct=selected ? '' : `<div class="field"><label for="joinCodeDirect">輸入房號</label><input id="joinCodeDirect" inputmode="numeric" maxlength="4" placeholder="輸入房號" value="${esc(state.joinCodeDirect)}"></div><button class="secondary joinAction" data-act="joinRoom">透過房號加入</button>`;
  return `${direct}<div class="field"><label>目前房間</label>${list}</div><div id="selectedJoin">${selectedJoinHtml(selected)}</div>`;
}
function selectedJoinHtml(selected=state.lobbyRooms.find(r=>r.code===state.selectedRoomCode)){
  if(!selected) return '';
  const name=state.joinName.trim();
  let content;
  if(!name) content='<p class="muted">請先輸入暱稱。</p>';
  else if(selected.ownerDeviceId!==deviceId && isOwnerName(selected,state.selectedPlayers||[],name)) content='<p class="muted">暱稱不能和房主相同。若你是房主，請用原裝置返回房間。</p>';
  else if(!state.selectedPlayers && !state.selectedPlayersError) content='<p class="muted">確認玩家暱稱中…</p>';
  else {
    const match=state.selectedPlayers?.find(p=>String(p.name||'').trim()===name);
    const password=joinCodeNeeded(match)?`<div class="field"><label for="joinCode">房號密碼</label><input id="joinCode" inputmode="numeric" maxlength="4" placeholder="輸入房號" value="${esc(state.joinPreviewCode)}"></div>`:'';
    content=`${password}<button class="secondary joinAction" data-act="joinRoom">加入選擇房間</button>`;
  }
  return `${content}<button class="secondary small" data-act="clearJoinSelect">取消選擇房間</button>`;
}
function joinCodeNeeded(player){ return !player || Boolean(player.playerDeviceId && player.playerDeviceId!==deviceId); }
let lobbyRequest=0;
let selectedRoomRequest=0;
async function loadLobbyRooms(){
  const request=++lobbyRequest;
  state.lobbyLoading=true;
  state.lobbyError=false;
  render();
  try{
    const snap=await getDocs(collection(db,'rooms'));
    const rooms=snap.docs.map(d=>({...d.data(),code:d.id}))
      .filter(r=>ROOM_VERSIONS.includes(r.version) && roomIsActive(r))
      .sort((a,b)=>Number(b.lastActiveAtMs||0)-Number(a.lastActiveAtMs||0)).slice(0,20);
    const withCounts=await Promise.all(rooms.map(async room=>{
      try { return {...room,playerCount:(await getDocs(playersRef(room.code))).size}; }
      catch { return {...room,playerCount:null}; }
    }));
    if(request!==lobbyRequest || state.modal!=='join') return;
    state.lobbyRooms=withCounts;
    if(!withCounts.some(r=>r.code===state.selectedRoomCode)) clearJoinSelection();
  }catch(e){
    if(request!==lobbyRequest || state.modal!=='join') return;
    state.lobbyError=true;
  }finally{
    if(request===lobbyRequest && state.modal==='join'){ state.lobbyLoading=false; render(); }
  }
}
function clearJoinSelection(){
  selectedRoomRequest++;
  Object.assign(state,{selectedRoomCode:'',joinPreviewCode:'',selectedPlayers:null,selectedPlayersError:false});
}
async function selectLobbyRoom(code){
  clearJoinSelection();
  const request=selectedRoomRequest;
  state.selectedRoomCode=code;
  render();
  try{
    const players=await getDocs(playersRef(code));
    if(request===selectedRoomRequest) state.selectedPlayers=players.docs.map(d=>({...d.data(),id:d.id}));
  }catch{
    if(request===selectedRoomRequest) state.selectedPlayersError=true;
  }
  if(request===selectedRoomRequest && state.modal==='join') render();
}
function idleText(ms){
  if(!ms) return '未知';
  const mins=Math.max(0,Math.floor((Date.now()-Number(ms))/60000));
  if(mins<1) return '剛剛';
  if(mins<60) return mins+' 分鐘';
  return Math.floor(mins/60)+' 小時 '+(mins%60)+' 分鐘';
}
function esc(s=''){ return String(s).replace(/[&<>'"]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }
function time(ms){ return ms ? new Date(ms).toLocaleTimeString() : '同步中'; }
function rememberedPlayerNames(){
  try{
    const names=JSON.parse(localStorage.getItem(LAST_PLAYER_NAMES_KEY)||'[]');
    if(Array.isArray(names)) return names;
  }catch {}
  return [];
}
function createNameInputs(){
  return Array.from({length:state.createCount},(_,i)=>{
    const name=state.createNames[i] ?? (i===0 ? localStorage.getItem(LAST_NICKNAME_KEY)||'房主' : '玩家'+(i+1));
    return `<div class="field"><label for="create-player-${i}">玩家 ${i+1}</label><input class="cname" id="create-player-${i}" data-create-name="${i}" value="${esc(name)}"></div>`;
  }).join('');
}
function bindJoinFields(){
  const jcd=$('#joinCodeDirect');
  if(jcd) jcd.oninput=()=>{ state.joinCodeDirect=jcd.value.replace(/\D/g,'').slice(0,4); jcd.value=state.joinCodeDirect; };
  const jc=$('#joinCode');
  if(jc) jc.oninput=()=>{ state.joinPreviewCode=jc.value.replace(/\D/g,'').slice(0,4); jc.value=state.joinPreviewCode; };
}
function bind(){
  $$('[data-act]').forEach(b=>b.onclick=()=>act(b.dataset.act));
  const changelog=$('#changelog');
  if(changelog) changelog.ontoggle=()=>{ state.changelogOpen=changelog.open; };
  $$('[data-qplayer]').forEach(inp=>{ inp.oninput=()=>{ state.quickTouched[inp.dataset.qplayer]=true; state.quickDraft[inp.dataset.qplayer]=inp.value; autoFillQuick(); syncQuickInputs(); }; });
  $$('[data-qadd]').forEach(b=>{ b.onclick=()=>{
    const id=b.dataset.pid;
    state.quickTouched[id]=true;
    state.quickDraft[id]=String((Number(state.quickDraft[id])||0)+Number(b.dataset.qadd));
    autoFillQuick();
    syncQuickInputs(id);
  }; });
  $$('[data-delrec]').forEach(b=>b.onclick=()=>act('deleteRecord',b.dataset.delrec));
  $$('[data-editrec]').forEach(b=>b.onclick=()=>openRecordEdit(b.dataset.editrec));
  $$('[data-editplayer]').forEach(input=>input.oninput=()=>{ state.recordEdit.points[input.dataset.editplayer]=input.value; });
  $$('[data-edit-sign]').forEach(button=>button.onclick=()=>{
    const id=button.dataset.editSign;
    const input=document.getElementById('edit-'+id);
    const value=input.value.trim();
    input.value=value.startsWith('-') ? value.slice(1) : '-'+(value==='0'?'':value.replace(/^\+/,''));
    state.recordEdit.points[id]=input.value;
  });
  const editNote=$('#editNote'); if(editNote) editNote.oninput=()=>{ state.recordEdit.note=editNote.value; };
  $$('[data-remplayer]').forEach(b=>b.onclick=()=>act('removePlayer',b.dataset.remplayer));
  $$('[data-transfer]').forEach(b=>b.onclick=()=>act('transferOwner',b.dataset.transfer));
  if(state.modal==='players' && state.manageDraft){
    const draft=state.manageDraft;
    $$('[data-name]').forEach(input=>input.oninput=()=>{ draft.players[input.dataset.name]=input.value; });
    $$('[data-quick-setting]').forEach(input=>input.oninput=()=>{ draft.quick[Number(input.dataset.quickSetting)]=input.value; });
    const newName=$('#newPlayer'); if(newName) newName.oninput=()=>{ draft.newName=newName.value; };
    const newStart=$('#newStart'); if(newStart) newStart.oninput=()=>{ draft.newStart=newStart.value; };
  }
  const jn=$('#joinName');
  if(jn) jn.oninput=()=>{
    state.joinName=jn.value;
    const selected=$('#selectedJoin');
    if(selected && state.selectedRoomCode){
      selected.innerHTML=selectedJoinHtml();
      selected.querySelectorAll('[data-act]').forEach(b=>b.onclick=()=>act(b.dataset.act));
      bindJoinFields();
    }
  };
  const rn=$('#roomName'); if(rn) rn.oninput=()=>{ state.createRoomName=rn.value; state.createNameSaved=true; };
  $$('.cname').forEach(input=>input.oninput=()=>{ state.createNames[Number(input.dataset.createName)]=input.value; });
  const start=$('#start'); if(start) start.oninput=()=>{ state.createStart=start.value; };
  const zero=$('#zero'); if(zero) zero.onchange=()=>{ state.createZero=zero.checked; };
  bindJoinFields();
  $$('[data-roompick]').forEach(b=>b.onclick=()=>selectLobbyRoom(b.dataset.roompick));
}
let crownCount=0, crownTimer;
const niuSeatKey=code=>`scorezero_niuniu_seat_${code}`;

function roomPlayerId(room){
  if(room.ownerDeviceId===deviceId) return room.ownerPlayerId;
  const nickname=localStorage.getItem(LAST_NICKNAME_KEY);
  const id=localStorage.getItem(niuSeatKey(room.code))||localStorage.getItem(playerKey(room.code,nickname));
  return id===room.ownerPlayerId ? null : id;
}

function rememberNiuSettings(game){
  const {settings,players}=game;
  rememberPreferences('niuniu',{...settings,fixedBankerName:players.find(player=>player.id===settings.fixedBanker)?.name??''});
}

function sameRevealRound(a,b){
  return a?.stage==='reveal' && b?.stage==='reveal' && a.session===b.session && a.round===b.round;
}

function mergeOpenCards(game,confirmed){
  let changed=false;
  const hands={...game.hands};
  for(const [id,hand] of Object.entries(hands)){
    const revealed=hand.revealed.map((open,i)=>open||Boolean(confirmed.hands[id]?.revealed[i]));
    if(revealed.some((open,i)=>open!==hand.revealed[i])){
      hands[id]={...hand,revealed};
      changed=true;
    }
  }
  return changed?{...game,hands}:game;
}

function displayedNiuGame(sync){
  const game=sync?.room.niuniu;
  if(game?.stage!=='reveal') return game;
  const actor=roomPlayerId(sync.room);
  const actions=[...sync.reveals.sending,...sync.reveals.queued]
    .filter(move=>move.actor===actor && sameRevealRound(move.game,game));
  if(!actions.length) return game;
  return revealCards(game,actions.map(move=>move.action),actor);
}

function queueNiuReveal(sync,action){
  const game=displayedNiuGame(sync);
  if(game?.stage!=='reveal') return;
  const actor=roomPlayerId(sync.room);
  try{
    if(revealCards(game,[action],actor)===game) return;
  }catch(error){ toast(error.message); return; }
  sync.reveals.queued.push({game,action,actor});
  render();
  scheduleNiuReveals(sync);
}

function scheduleNiuReveals(sync){
  const group=sync.reveals;
  if(group.timer || group.sending.length || !group.queued.length) return;
  group.timer=setTimeout(()=>{ group.timer=null; void flushNiuReveals(sync); },group.retryDelay||35);
}

async function flushNiuReveals(sync){
  if(roomSync!==sync) return;
  const {room,reveals:group}=sync;
  if(navigator.onLine===false){
    group.retryDelay=1000;
    scheduleNiuReveals(sync);
    return;
  }
  const expected=room.niuniu;
  group.sending=group.queued.splice(0).filter(move=>sameRevealRound(move.game,expected));
  if(!group.sending.length) return;
  const sending=group.sending;
  const ref=roomRef(room.code);
  try{
    const write=runTransaction(db,async transaction=>{
      const fresh=(await transaction.get(ref)).data();
      if(!fresh || !roomIsActive(fresh) || !sameRevealRound(expected,fresh.niuniu)) return null;
      const game=fresh.niuniu;
      const actor=roomPlayerId({...fresh,code:room.code});
      const actions=sending.filter(move=>move.actor===actor).map(move=>move.action);
      const next=revealCards(game,actions,actor);
      if(next!==game){
        const fields=Object.entries(next.hands).filter(([id,hand])=>hand!==game.hands[id])
          .flatMap(([id,hand])=>[new FieldPath('niuniu','hands',id,'revealed'),hand.revealed]);
        const activity=roomActivity();
        transaction.update(ref,'lastActiveAtMs',activity.lastActiveAtMs,'expiresAtMs',activity.expiresAtMs,...fields);
      }
      return next;
    },{maxAttempts:3});
    const confirmed=await withNetworkTimeout(write,'開牌同步逾時');
    if(roomSync===sync && sameRevealRound(room.niuniu,confirmed)) room.niuniu=mergeOpenCards(room.niuniu,confirmed);
    group.retryDelay=0;
  }catch(error){
    console.warn('妞妞開牌同步失敗',error);
    if(roomSync===sync && sameRevealRound(room.niuniu,expected)){
      // Replaying these actions is safe: open cards only change from false
      // to true and the transaction checks the session and round.
      group.queued.unshift(...sending);
      group.retryDelay=Math.min(group.retryDelay?group.retryDelay*2:300,5000);
      scheduleRoomRender();
    }
  }finally{
    group.sending=[];
    if(roomSync===sync){ render(); scheduleNiuReveals(sync); }
  }
}

async function niuAction(type,params={}){
  if(type==='lobby'){ leaveRoom(); render(); return; }
  const sync=roomSync;
  if(!sync) return;
  if(type==='reveal' || type==='forceAll') return queueNiuReveal(sync,{type,...params});
  if(sync.niuPending) return;
  if(type==='settle' && (sync.reveals.queued.length || sync.reveals.sending.length)) return;
  const active=sync.room;
  if(type==='crown'){
    if(!isOwner()||active.niuniu) return;
    clearTimeout(crownTimer);
    crownCount++;
    if(crownCount<6){
      crownTimer=setTimeout(()=>{crownCount=0;},2500);
      return;
    }
    crownCount=0;
    state.modal='games';
    render();
    return;
  }
  const {code,niuniu:expected}=active;
  const ref=roomRef(code);
  const actor=roomPlayerId(active);
  sync.niuPending=type;
  render();
  try{
    const result=await withNetworkTimeout(runTransaction(db,async transaction=>{
      const room=(await transaction.get(ref)).data();
      if(!room||!roomIsActive(room)) throw new Error('房間已關閉或逾期');
      const owner=room.ownerDeviceId===deviceId;
      const current=room.niuniu;
      if(type==='start'){
        if(!owner||current) return;
        if(['arrange','reveal'].includes(room.thirteen?.stage)) throw new Error('請先完成或取消十三支牌局');
        const players=(await getDocs(query(playersRef(code),orderBy('order','asc')))).docs
          .map(d=>({id:d.id,...d.data()}));
        const niuniu=newGame(players,room.ownerPlayerId,uid()+Date.now().toString(36),readPreferences('niuniu'));
        const activity=roomActivity();
        transaction.update(ref,{niuniu,thirteen:null,...activity});
        return {niuniu,activity};
      }
      if(!current||!expected||current.session!==expected.session||
        current.round!==expected.round||current.stage!==expected.stage) return;
      let scores;
      if(type==='settle'){
        if(actor!==current.banker) throw new Error('只有莊家可以結算');
        const [players,records]=await Promise.all([
          Promise.all(current.players.map(p=>transaction.get(doc(playersRef(code),p.id)))),
          getDocs(query(recordsRef(code),orderBy('createdAtMs','asc')))
        ]);
        if(players.some(p=>!p.exists())) throw new Error('玩家名單已變更，請結束本局後重新開啟妞妞');
        const totals={...room,rawPlayers:players.map(p=>({id:p.id,...p.data()})),allRecords:records.docs.map(d=>d.data())};
        calcScores(totals);
        scores=Object.fromEntries(totals.players.map(p=>[p.id,p.score]));
      }
      const niuniu=playGame(current,{type,...params},{actor,owner,scores});
      const activity=roomActivity();
      if(type==='settle'){
        const record=doc(recordsRef(code),`niuniu-${current.session}-${current.round}`);
        const scoring={
          items:Object.entries(niuniu.settled.deltas).map(([playerId,points])=>({playerId,points})),
          note:`妞妞第 ${current.round} 局｜底注 ${current.settings.base} 點`,
          createdByDeviceId:deviceId,createdAt:serverTimestamp(),createdAtMs:Date.now(),
          scoreGeneration:room.scoreGeneration||''
        };
        transaction.set(record,scoring);
        activity.lastScore=scoreMarker(record.id,scoring);
      }
      transaction.update(ref,{niuniu,...activity});
      return {niuniu,activity};
    },{maxAttempts:3}),'妞妞同步逾時，請稍後再試');
    if(result?.niuniu&&['configure','nextRound'].includes(type)) rememberNiuSettings(result.niuniu);
    if(result && roomSync===sync){
      const current=sync.room.niuniu;
      if((!current && !expected) || (current && expected && current.session===expected.session &&
        current.round===expected.round && current.stage===expected.stage)){
        Object.assign(sync.room,result.activity,{niuniu:result.niuniu});
        if(type==='start') sync.room.thirteen=null;
        scheduleScoreRepair(sync);
      }
    }
  }catch(error){
    console.error(error);
    if(state.room?.code===code) toast(error.code?'妞妞同步失敗，請再試一次':(error.message||'妞妞同步失敗'));
  }finally{
    sync.niuPending=null;
    if(roomSync===sync) render();
  }
}

function bindNiuniu(previous,scroll){
  $('.niuOverlay').scrollTop=scroll;
  const settle=$('.niuOverlay [data-niu-action="settle"]');
  const {queued,sending}=roomSync.reveals;
  const pendingNotice=$('[data-reveal-sync]');
  if(pendingNotice){
    const pending=queued.length||sending.length;
    pendingNotice.hidden=!pending;
    pendingNotice.textContent=navigator.onLine===false?'離線，開牌已保留':'開牌同步中…';
  }
  if(settle && !settle.disabled && (queued.length || sending.length)){
    settle.disabled=true;
    settle.textContent='開牌同步中…';
  }
  $$('[data-niu-card]').forEach(button=>button.onclick=()=>{
    const [playerId,index]=button.dataset.niuCard.split(':');
    niuAction('reveal',{playerId,index:Number(index)});
  });
  $$('[data-niu-reveal]').forEach(button=>button.onclick=()=>niuAction('reveal',{playerId:button.dataset.niuReveal}));
  const setup=$('#niuSettings');
  const next=$('#niuNext');
  const game=state.room.niuniu;
  const pending=roomSync.niuPending;
  const pendingButton=pending==='configure'?setup?.querySelector('button.gold'):
    pending==='nextRound'?next?.querySelector('button.gold'):
      pending?document.querySelector(`.niuOverlay [data-niu-action="${pending}"]`):null;
  if(pendingButton){ pendingButton.disabled=true; pendingButton.textContent='同步中…'; }
  if(setup){
    for(const key of ['bankerMode','fixedBanker','deckMode']) setup.elements[key].value=game.settings[key];
    setup.onsubmit=event=>{
      event.preventDefault();
      const f=new FormData(setup);
      const special=Object.keys(game.settings.special);
      niuAction('configure',{settings:{
        bankerMode:f.get('bankerMode'),fixedBanker:f.get('fixedBanker'),deckMode:f.get('deckMode'),
        base:Number(f.get('base')),lowMax:Number(f.get('highFrom'))-1,
        special:Object.fromEntries(special.map(k=>[k,f.has(k)])),
        multipliers:Object.fromEntries([...special,'high','niu'].map(k=>[k,Number(f.get('m_'+k))]))
      }});
    };
  }
  if(next) next.onsubmit=event=>{
    event.preventDefault();
    const f=new FormData(next);
    niuAction('nextRound',{banker:f.get('nextBanker'),base:Number(f.get('base'))});
  };
  const form=setup||next;
  const saved=form&&previous?.querySelector('form');
  if(saved) for(const input of form.elements){
    const old=input.name&&saved.elements.namedItem(input.name);
    if(!old) continue;
    if(input.type==='checkbox') input.checked=old.checked;
    else input.value=old.value;
  }
}

function syncQuickInputs(changedId){
  $$('[data-qplayer]').forEach(i=>{
    if(document.activeElement!==i || i.dataset.qplayer===changedId) i.value=state.quickDraft[i.dataset.qplayer]??'';
  });
  $$('[data-qauto]').forEach(label=>{
    const id=label.dataset.qauto;
    label.hidden=!autoBalanceOn() || !!state.quickTouched[id] || !state.quickDraft[id];
  });
}
function readPoints(value){
  const text=String(value??'').trim().replace(/^[−－]/,'-').replace(',','.');
  if(!text) return 0;
  if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) || !Number.isFinite(Number(text))) return NaN;
  return Number(text);
}
function autoFillQuick(){
  const players = state.room?.players||[];
  const manual = players.filter(p=>state.quickTouched[p.id]);
  const free = players.filter(p=>!state.quickTouched[p.id]);
  free.forEach(p=>{ state.quickDraft[p.id]=''; });
  if(autoBalanceOn() && players.length>=2 && manual.length===players.length-1 && free.length===1){
    const sum=manual.reduce((a,p)=>a+readPoints(state.quickDraft[p.id]),0);
    if(Number.isFinite(sum)) state.quickDraft[free[0].id]=String(-sum);
  }
}
function currentQuickItems(){ return state.room.players.map(p=>({playerId:p.id,points:readPoints(state.quickDraft[p.id])})); }

function openScoreConfirmation(items,note=''){
  if(items.some(i=>!Number.isFinite(i.points))) return toast('請確認分數格式');
  const changes=items.filter(i=>i.points!==0);
  if(!changes.length) return toast('請先輸入分數');
  const {code}=state.room;
  state.pendingRecord={id:doc(recordsRef(code)).id,items:changes,note,code,generation:state.room.scoreGeneration||''};
  state.modal='confirmScore';
  render();
}

function openRecordEdit(id){
  const rec=state.room.records.find(x=>x.id===id);
  if(!rec || !isOwner()) return;
  state.recordEdit={id,note:rec.note||'',points:Object.fromEntries((rec.items||[]).map(i=>[i.playerId,String(i.points)]))};
  state.modal='editRecord';
  render();
}

async function act(a,id){
  try{
    if(a==='home'){ leaveRoom(); render(); }
    if(a==='returnRoom') await returnRoom();
    if(['startThirteen','resumeThirteen'].includes(a)&&state.room){
      if(a==='startThirteen'&&!isOwner()) return;
      location.assign('./thirteen.html?room='+encodeURIComponent(state.room.code)+(a==='startThirteen'?'&open=1':''));
    }
    if(a==='startNiuniu'){
      state.modal=null;
      if(['arrange','reveal'].includes(state.room?.thirteen?.stage)){
        return toast('請先完成或取消十三支牌局');
      }
      await niuAction('start');
    }
    if(a==='installApp') await installApp();
    if(a==='shareApp') await shareApp();
    if(a==='createSetup'){
      const saved=readPreferences('board');
      const names=rememberedPlayerNames();
      const previousCount=saved.count??names.length;
      const count=Number.isInteger(previousCount)&&previousCount>=1&&previousCount<=20?previousCount:DEFAULT_PLAYER_COUNT;
      Object.assign(state,{modal:'create',createCount:count,createRoomName:saved.roomName||randomRoomName(),
        createNameSaved:Boolean(saved.roomName),createNames:names,
        createStart:String(saved.start??0),createZero:saved.zeroCheck!==false});
      render();
    }
    if(a==='joinSetup'){
      clearJoinSelection();
      Object.assign(state,{modal:'join',joinCodeDirect:'',lobbyRooms:[]});
      await loadLobbyRooms();
    }
    if(a==='closeModal'){ state.modal=null; state.pendingRecord=null; state.recordEdit=null; state.manageDraft=null; render(); }
    if(a==='decCount'){ state.createCount=Math.max(1,Number(state.createCount||1)-1); render(); }
    if(a==='incCount'){ state.createCount=Math.min(20,Number(state.createCount||1)+1); render(); }
    if(a==='toggleLight'){ state.light=!state.light; rememberPreferences('board',{light:state.light}); render(); }
    if(a==='toggleAwake'){ await setAwake(!state.awake); render(); }
    if(a==='clearQuick'){ state.quickDraft={}; state.quickTouched={}; render(); }
    if(a==='openPlayers'){
      state.manageDraft={players:{},quick:quickValues().map(String),newName:'',newStart:''};
      state.modal='players'; render();
    }
    if(a==='refreshRoom') await refreshRoom(true);
    if(a==='openHistory'){ state.recordEdit=null; state.modal='history'; render(); }
    if(a==='createRoom') await createRoom();
    if(a==='joinRoom') await joinRoom();
    if(a==='loadRooms') await loadLobbyRooms();
    if(a==='clearJoinSelect'){ clearJoinSelection(); render(); }
    if(a==='closeRoom') await closeRoom();
    if(a==='clearRoomRecords') await clearRoomRecords();
    if(a==='toggleAutoBalance') await toggleAutoBalance();
    if(a==='submitQuick') openScoreConfirmation(currentQuickItems());
    if(a==='confirmScore') await submitRecord();
    if(a==='submitRecord'){
      const items=$$('[data-player]').map(i=>({playerId:i.dataset.player,points:readPoints(i.value)}));
      openScoreConfirmation(items,$('#note').value||'');
    }
    if(a==='editRoomName') await editRoomName();
    if(a==='savePlayers') await savePlayers();
    if(a==='saveQuickSettings') await saveQuickSettings();
    if(a==='transferOwner') await transferOwner(id);
    if(a==='acceptOwner') await acceptOwner();
    if(a==='cancelOwner') await cancelOwnerTransfer();
    if(a==='removePlayer') await removePlayer(id);
    if(a==='deleteRecord') await deleteRecord(id);
    if(a==='saveRecordEdit') await saveRecordEdit();
  }catch(e){ console.error(e); toast('操作失敗：'+(e.message||e)); }
}


async function installApp(){
  if(window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone){ toast('已是主畫面模式'); return; }
  if(installPromptEvent){
    const promptEvent = installPromptEvent;
    installPromptEvent = null;
    await promptEvent.prompt();
    await promptEvent.userChoice.catch(()=>null);
    render();
  }else{
    state.modal='install';
    render();
  }
}
async function shareApp(){
  const shareData={title:'ScoreZero 撲克記分板', text:'多人同步記分，總和自動檢查。', url:location.href};
  try{ if(navigator.share) await navigator.share(shareData); else { await navigator.clipboard.writeText(location.href); toast('網址已複製'); } }
  catch(e){}
}

async function returnRoom(){
  const c=localStorage.getItem(LAST_ROOM_KEY)||'';
  if(!/^\d{4}$/.test(c)) return toast('尚無可返回房間');
  setLoading('返回房間中');
  try{
    const snap=await getDoc(roomRef(c));
    if(!snap.exists()) return toast('房間不存在或已關閉');
    const data=snap.data();
    if(data.closed) return toast('房間已關閉');
    if(data.expiresAtMs && Date.now()>Number(data.expiresAtMs)){ await closeExpiredRoom(c); return toast('房間已閒置超過 24 小時'); }
    state.quickDraft={}; state.quickTouched={}; state.screen='room'; state.modal=null;
    subscribeRoom(c,data);
    void registerReturningPlayer(c).catch(error=>console.warn('無法登記返回房間的裝置',error));
  } finally { setLoading(''); }
}

async function registerReturningPlayer(code){
  const ref=roomRef(code);
  await runTransaction(db,async transaction=>{
    const room=(await transaction.get(ref)).data();
    if(!room || !roomIsActive(room)) return;
    const id=roomPlayerId({...room,code});
    if(id){
      const player=await transaction.get(doc(playersRef(code),id));
      if(player.exists() && !player.data().playerDeviceId) transaction.update(player.ref,{playerDeviceId:deviceId});
    }
    transaction.update(ref,roomActivity());
  },{maxAttempts:2});
}
async function editRoomName(){
  if(!isOwner()) return;
  const name=prompt('請輸入新的房間名稱', state.room?.name||'記分房');
  if(name===null) return;
  const v=name.trim();
  if(!v) return toast('房名不可空白');
  const ref=roomRef(state.room.code);
  await runTransaction(db,async transaction=>{
    const room=(await transaction.get(ref)).data();
    if(room?.ownerDeviceId!==deviceId || !roomIsActive(room)) throw new Error('只有目前的房主可以修改房名');
    transaction.update(ref,{name:v,...roomActivity()});
  });
  toast('房名已更新');
}

async function createRoom(){
  if(state.busy) return; state.busy=true;
  try{
    const names=$$('.cname').map(i=>i.value.trim());
    const start=readPoints(state.createStart);
    if(names.some(name=>!name)) return toast('請填寫每位玩家的暱稱');
    if(new Set(names).size!==names.length) return toast('玩家暱稱不可重複');
    if(!Number.isFinite(start)) return toast('請確認起始分數格式');
    setLoading('建立房間中');
    const ownerPlayerId = uid();
    const createdAtMs=Date.now();
    const saved=readPreferences('board');
    const room={
      name:state.createRoomName.trim()||randomRoomName(), version:VERSION,
      zeroCheck:state.createZero, ownerDeviceId:deviceId, ownerPlayerId, ownerName:names[0],
      defaultStart:start, quickValues:Array.isArray(saved.quickValues)?sortQuickValues(saved.quickValues):DEFAULT_QUICK_VALUES,
      autoBalance:saved.autoBalance!==false, closed:false,
      createdAt:serverTimestamp(), createdAtMs, ...roomActivity()
    };
    const players=names.map((name,order)=>({
      id:order===0?ownerPlayerId:uid(), name, startScore:start, order,
      ...(order===0?{playerDeviceId:deviceId}:{}),
      joinedAt:serverTimestamp(), joinedAtMs:createdAtMs+order
    }));
    const created=await saveNewRoom(room,players);
    rememberPreferences('board',{count:names.length,start,zeroCheck:room.zeroCheck,roomName:state.createNameSaved?state.createRoomName.trim():''});
    localStorage.setItem(LAST_NICKNAME_KEY,names[0]);
    localStorage.setItem(LAST_PLAYER_NAMES_KEY,JSON.stringify(names));
    state.joinName=names[0];
    localStorage.setItem(playerKey(created.code,names[0]), ownerPlayerId);
    localStorage.setItem(niuSeatKey(created.code),ownerPlayerId);
    state.quickDraft={}; state.quickTouched={}; state.screen='room'; state.modal=null;
    await subscribeRoom(created.code,created,players);
  } finally { state.busy=false; setLoading(''); }
}
async function joinRoom(){
  const name=state.joinName.trim();
  if(!name) return toast('請先輸入暱稱');
  const selected=state.selectedRoomCode;
  const c=selected||state.joinCodeDirect;
  const typed=selected?state.joinPreviewCode:state.joinCodeDirect;
  if(!/^\d{4}$/.test(c)) return toast('請輸入 4 碼房號');
  if(state.busy) return; state.busy=true;
  setLoading('加入房間中');
  try{
    const newPlayerId=uid();
    const result=await runTransaction(db,async transaction=>{
      const ref=roomRef(c);
      const snap=await transaction.get(ref);
      if(!snap.exists()) return {error:'找不到房間'};
      const room=snap.data();
      if(room.closed) return {error:'房間已關閉'};
      if(!roomIsActive(room)) return {error:'房間已閒置超過 24 小時'};
      const ps=await getDocs(playersRef(c));
      const players=ps.docs.map(d=>({...d.data(),id:d.id}));
      if(room.ownerDeviceId!==deviceId && isOwnerName(room,players,name)) return {error:'暱稱不能和房主相同。若你是房主，請返回房間。'};
      const existing=players.find(p=>String(p.name||'').trim()===name);
      if(selected && joinCodeNeeded(existing) && typed!==c) return {error:typed?'房號密碼錯誤':'請輸入 4 碼房號'};
      if(!existing){
        const now=Date.now();
        transaction.set(doc(playersRef(c),newPlayerId),{
          name,startScore:Number(room.defaultStart||0),startGeneration:room.startGeneration||'',
          order:now,joinedAt:serverTimestamp(),joinedAtMs:now,playerDeviceId:deviceId
        });
      }else if(existing.id!==room.ownerPlayerId && existing.playerDeviceId!==deviceId){
        const player=await transaction.get(doc(playersRef(c),existing.id));
        if(!player.exists()) return {error:'玩家名單已變更，請再加入一次'};
        if(selected && joinCodeNeeded(player.data()) && typed!==c) return {error:'請輸入 4 碼房號'};
        transaction.update(player.ref,{playerDeviceId:deviceId});
      }
      const activity=roomActivity();
      transaction.update(ref,activity);
      return {room:{...room,...activity},playerId:existing?.id||newPlayerId};
    });
    if(result.error) return toast(result.error);
    localStorage.setItem(LAST_NICKNAME_KEY,name);
    localStorage.setItem(playerKey(c,name),result.playerId);
    localStorage.setItem(niuSeatKey(c),result.playerId);
    state.joinName=name;
    state.quickDraft={}; state.quickTouched={}; state.screen='room'; state.modal=null;
    await subscribeRoom(c,result.room);
  } finally { state.busy=false; setLoading(''); }
}
function scoreKey(items){
  return JSON.stringify(items.filter(item=>Number(item.points)!==0)
    .map(item=>[item.playerId,Number(item.points)]).sort(([a],[b])=>a.localeCompare(b)));
}

function scoreMarker(id,record){
  return {id,key:scoreKey(record.items),at:record.createdAtMs,generation:record.scoreGeneration||''};
}

function finishScore(pending){
  if(state.pendingRecord!==pending) return;
  Object.assign(state,{quickDraft:{},quickTouched:{},pendingRecord:null,modal:null,scoreSending:false});
  toast('已提交','scoreSaved');
  $('.scoreCard')?.scrollIntoView({block:'start'});
}

function scheduleScoreRetry(sync,pending,delay){
  if(roomSync!==sync || state.pendingRecord!==pending || !pending.retryRequested) return;
  clearTimeout(sync.scoreRetryTimer);
  sync.scoreRetryTimer=setTimeout(()=>{
    sync.scoreRetryTimer=null;
    if(roomSync!==sync || state.pendingRecord!==pending || !pending.retryRequested) return;
    if(navigator.onLine===false || state.busy || state.scoreSending){
      scheduleScoreRetry(sync,pending,1000);
      return;
    }
    void submitRecord();
  },delay);
}

async function submitRecord(){
  const pending=state.pendingRecord;
  const sync=roomSync;
  if(!pending || !sync || state.busy || state.scoreSending) return;
  pending.retryRequested=true;
  if(navigator.onLine===false){
    scheduleScoreRetry(sync,pending,1000);
    return toast('目前離線，已保留分數，恢復連線後自動送出');
  }
  clearTimeout(sync.scoreRetryTimer);
  state.scoreSending=true;
  render();
  try{
    const ref=roomRef(pending.code);
    const record=doc(recordsRef(pending.code),pending.id);
    const key=scoreKey(pending.items);
    const write=runTransaction(db,async transaction=>{
      const [snap,existing,...players]=await Promise.all([
        transaction.get(ref),transaction.get(record),
        ...pending.items.map(item=>transaction.get(doc(playersRef(pending.code),item.playerId)))
      ]);
      const room=snap.data();
      if(!room || !roomIsActive(room)) throw new Error('房間已關閉或逾時');
      if((room.scoreGeneration||'')!==pending.generation) throw new Error('計分已清空，請重新輸入');
      if(existing.exists()) return {id:pending.id,...existing.data()};
      if(players.some(player=>!player.exists())) throw new Error('玩家名單已變更，請重新輸入');
      const now=Date.now();
      const local=sync.room.records.at(-1);
      let last=room.lastScore;
      if(last?.generation!==pending.generation) last=null;
      if(local && (!last || local.createdAtMs>last.at)) last=scoreMarker(local.id,local);
      if(last?.key===key && Math.abs(now-last.at)<DUPLICATE_SCORE_MS){
        const previous=(await transaction.get(doc(recordsRef(pending.code),last.id))).data();
        if(previous && (previous.scoreGeneration||'')===pending.generation && scoreKey(previous.items)===key){
          throw new Error('與上一筆分數相同，請等 5 秒再送出');
        }
      }
      const saved={
        items:pending.items,note:pending.note,createdByDeviceId:deviceId,
        createdAtMs:now,scoreGeneration:pending.generation
      };
      transaction.set(record,{...saved,createdAt:serverTimestamp()});
      transaction.update(ref,{...roomActivity(),lastScore:scoreMarker(pending.id,saved)});
      return {id:pending.id,...saved};
    },{maxAttempts:3}).then(saved=>{
      if(roomSync!==sync || (sync.room.scoreGeneration||'')!==pending.generation) return;
      if(!sync.room.allRecords.some(r=>r.id===saved.id)){
        sync.committed.set(saved.id,saved);
        updateRoomRecords(sync,[...sync.room.allRecords,saved]);
      }
      if(state.pendingRecord===pending) finishScore(pending);
      else render();
    });
    await withNetworkTimeout(write,'尚未收到送出確認，分數已保留。可再按一次「確認送出」');
  }catch(error){
    if(roomSync!==sync || state.pendingRecord!==pending) return;
    if(error.code) console.warn('計分提交失敗',error);
    const retryable=['unavailable','deadline-exceeded','aborted','cancelled','scorezero-timeout'].includes(error.code) || navigator.onLine===false;
    if(retryable){
      pending.retryDelay=Math.min(pending.retryDelay?pending.retryDelay*2:1000,10000);
      scheduleScoreRetry(sync,pending,pending.retryDelay);
      toast('尚未確認送出，已保留分數，將自動重試');
    }else{
      pending.retryRequested=false;
      toast(error.code?'送出失敗，已保留分數。請確認連線後再試':error.message);
    }
  }finally{
    if(roomSync===sync && state.pendingRecord===pending){
      state.scoreSending=false;
      render();
    }
  }
}

async function deleteRecord(id){
  const active=state.room;
  if(!isOwner()) return toast('只有房主可以刪除');
  await runTransaction(db,async transaction=>{
    const ref=roomRef(active.code);
    const room=(await transaction.get(ref)).data();
    if(room?.ownerDeviceId!==deviceId || !roomIsActive(room)) throw new Error('只有目前的房主可以刪除');
    transaction.delete(doc(recordsRef(active.code),id));
    transaction.update(ref,{...roomActivity(),...(room.lastScore?.id===id?{lastScore:null}:{})});
  });
  if(state.room===active){ state.modal='history'; toast('已刪除'); }
}
async function saveRecordEdit(){
  if(!isOwner()) return toast('只有房主可以修改');
  const edit=state.recordEdit;
  const code=state.room.code;
  const inputs=state.room.players.map(p=>({playerId:p.id,points:readPoints(edit.points[p.id])}));
  if(inputs.some(i=>!Number.isFinite(i.points))) return toast('請確認分數格式');
  const items=inputs.filter(i=>i.points!==0);
  const ref=roomRef(code);
  const record=doc(recordsRef(code),edit.id);
  await runTransaction(db,async transaction=>{
    const [room,rec]=await Promise.all([transaction.get(ref),transaction.get(record)]);
    const data=room.data();
    if(data?.ownerDeviceId!==deviceId || !roomIsActive(data)) throw new Error('只有目前的房主可以修改');
    if(!rec.exists() || (rec.data().scoreGeneration||'')!==(data.scoreGeneration||'')) throw new Error('這筆計分已清除');
    transaction.update(record,{items,note:edit.note,editedAt:serverTimestamp(),editedAtMs:Date.now()});
    const activity=roomActivity();
    if(data.lastScore?.id===edit.id) activity.lastScore=scoreMarker(edit.id,{...rec.data(),items});
    transaction.update(ref,activity);
  });
  state.recordEdit=null; state.modal='history'; toast('已修改');
}
async function savePlayers(){
  if(!isOwner()) return toast('只有房主可以修改玩家');
  const active=state.room;
  const {code}=active;
  const draft=state.manageDraft;
  const current=active.players.map(p=>({
    id:p.id,
    name:(draft.players[p.id]??p.name).trim()
  }));
  const newName=draft.newName.trim();
  const newStart=readPoints(draft.newStart);
  const names=current.map(p=>p.name).concat(newName?[newName]:[]);
  if(names.some(name=>!name)) return toast('玩家暱稱不可空白');
  if(new Set(names).size!==names.length) return toast('玩家暱稱不可重複');
  if(!Number.isFinite(newStart)) return toast('請確認起始分數格式');
  const newId=uid();
  await runTransaction(db,async transaction=>{
    const ref=roomRef(code);
    const snapshot=await transaction.get(ref);
    const room=snapshot.data();
    if(room?.ownerDeviceId!==deviceId || !roomIsActive(room)) throw new Error('只有目前的房主可以修改');
    const actual=await getDocs(playersRef(code));
    const seenIds=new Set(current.map(p=>p.id));
    const addedNames=actual.docs.filter(d=>!seenIds.has(d.id)).map(d=>String(d.data().name).trim());
    if(addedNames.some(name=>names.includes(name))) throw new Error('有玩家剛加入且暱稱重複，請重新開啟玩家設定');
    current.forEach(({id,name})=>{
      transaction.update(doc(playersRef(code),id),{name});
    });
    if(newName){
      const now=Date.now();
      transaction.set(doc(playersRef(code),newId),{
        name:newName,startScore:newStart,startGeneration:room.startGeneration||'',order:now,joinedAt:serverTimestamp(),joinedAtMs:now
      });
    }
    const owner=current.find(p=>p.id===room.ownerPlayerId);
    transaction.update(ref,{...(owner?{ownerName:owner.name}:{}),...roomActivity()});
  });
  if(state.room===active){
    draft.players={}; draft.newName=''; draft.newStart='';
    toast('玩家已儲存');
  }
}

async function saveQuickSettings(){
  const active=state.room;
  const values=state.manageDraft.quick.filter(value=>value.trim()!=='').map(Number);
  if(values.some(value=>!Number.isFinite(value) || value<0)) return toast('快速鍵請輸入 0 或正數');
  const sorted=sortQuickValues(values);
  const ref=roomRef(active.code);
  await runTransaction(db,async transaction=>{
    const room=(await transaction.get(ref)).data();
    if(!room || !roomIsActive(room)) throw new Error('房間已關閉或逾時');
    if(room.ownerDeviceId!==deviceId){
      const id=roomPlayerId({...room,code:active.code});
      if(!id || !(await transaction.get(doc(playersRef(active.code),id))).exists()){
        throw new Error('請先以玩家暱稱加入房間');
      }
    }
    transaction.update(ref,{quickValues:sorted,...roomActivity()});
  });
  rememberPreferences('board',{quickValues:sorted});
  if(state.room!==active) return;
  if(state.manageDraft) state.manageDraft.quick=sorted.map(String);
  toast('快速鍵已儲存');
}

async function transferOwner(id){
  if(!isOwner()) return toast('只有房主可以轉移');
  const active=state.room;
  const player=active.players.find(p=>p.id===id);
  if(!player || id===active.ownerPlayerId) return toast('請選擇其他玩家');
  if(!confirm('確定將房主轉移給「'+player.name+'」？')) return;
  const ref=roomRef(active.code);
  const previousId=await runTransaction(db,async transaction=>{
    const [roomSnap,target]=await Promise.all([
      transaction.get(ref),transaction.get(doc(playersRef(active.code),id))
    ]);
    const current=roomSnap.data();
    if(current?.ownerDeviceId!==deviceId || !roomIsActive(current)) throw new Error('只有目前的房主可以轉移');
    const next=target.data();
    if(!next || id===current.ownerPlayerId) throw new Error('玩家狀態已變更，請重新選擇');
    transaction.update(ref,{ownerTransfer:{playerId:id},...roomActivity()});
    return current.ownerPlayerId;
  });
  if(previousId) localStorage.setItem(niuSeatKey(active.code),previousId);
  if(state.room===active) toast('已送出房主邀請，等待玩家接任');
}

async function acceptOwner(){
  const active=state.room;
  if(!active || isOwner()) return;
  const id=roomPlayerId(active);
  if(!id || id!==active.ownerTransfer?.playerId) return toast('房主邀請已變更');
  const ref=roomRef(active.code);
  await runTransaction(db,async transaction=>{
    const [roomSnap,target]=await Promise.all([
      transaction.get(ref),transaction.get(doc(playersRef(active.code),id))
    ]);
    const room=roomSnap.data();
    const player=target.data();
    if(room?.ownerDeviceId===deviceId && room.ownerPlayerId===id && roomIsActive(room)) return;
    if(!room || !roomIsActive(room) || room.ownerTransfer?.playerId!==id || !player){
      throw new Error('房主邀請已失效');
    }
    if(player.playerDeviceId && player.playerDeviceId!==deviceId) throw new Error('請以原暱稱重新加入房間後接任');
    if(!player.playerDeviceId) transaction.update(target.ref,{playerDeviceId:deviceId});
    transaction.update(ref,{
      ownerDeviceId:deviceId,ownerPlayerId:id,ownerName:player.name,
      ownerTransfer:null,...roomActivity()
    });
  });
  if(state.room===active) toast('已接任房主');
}

async function cancelOwnerTransfer(){
  const active=state.room;
  if(!active || !isOwner()) return;
  const ref=roomRef(active.code);
  await runTransaction(db,async transaction=>{
    const room=(await transaction.get(ref)).data();
    if(room?.ownerDeviceId!==deviceId || !roomIsActive(room)) throw new Error('只有目前的房主可以取消');
    transaction.update(ref,{ownerTransfer:null,...roomActivity()});
  });
  if(state.room===active) toast('已取消轉移');
}
async function toggleAutoBalance(){
  if(!isOwner()) return toast('只有房主可以切換自動計算');
  const ref=roomRef(state.room.code);
  const autoBalance=await runTransaction(db,async transaction=>{
    const snap=await transaction.get(ref);
    const room=snap.data();
    if(room?.ownerDeviceId!==deviceId || !roomIsActive(room)) throw new Error('只有目前的房主可以切換自動計算');
    const next=room.autoBalance===false;
    transaction.update(ref,{autoBalance:next,...roomActivity()});
    return next;
  });
  rememberPreferences('board',{autoBalance});
}

async function removePlayer(id){
  if(!isOwner()) return toast('只有房主可以移除玩家');
  const active=state.room;
  if(active.players.length<=1) return toast('至少需保留 1 位玩家');
  if(id===active.ownerPlayerId) return toast('房主玩家不可直接移除');
  if(!confirm('確定要移除這位玩家？相關歷史紀錄仍會保留，但名稱可能顯示為玩家。')) return;
  const ref=roomRef(active.code);
  await runTransaction(db,async transaction=>{
    const room=(await transaction.get(ref)).data();
    if(room?.ownerDeviceId!==deviceId || !roomIsActive(room)) throw new Error('只有目前的房主可以移除玩家');
    if(id===room.ownerPlayerId) throw new Error('房主玩家不可直接移除');
    transaction.delete(doc(playersRef(active.code),id));
    transaction.update(ref,{...roomActivity(),...(room.ownerTransfer?.playerId===id?{ownerTransfer:null}:{})});
  });
  if(state.room===active) toast('已移除玩家');
}
async function clearRoomRecords(){
  if(!isOwner()) return toast('只有房主可以清除本局');
  if(state.busy || !confirm('確定清除本局計分與歷史紀錄？玩家會保留。')) return;
  const code=state.room.code;
  const generation=uid();
  state.busy=true;
  setLoading('清除本局中');
  try{
    const ref=roomRef(code);
    const previous=await runTransaction(db,async transaction=>{
      const room=(await transaction.get(ref)).data();
      if(room?.ownerDeviceId!==deviceId || !roomIsActive(room)) throw new Error('只有目前的房主可以清除計分');
      transaction.update(ref,{scoreGeneration:generation,lastScore:null,niuniu:null,thirteen:null,...roomActivity()});
      return room.scoreGeneration||'';
    });
    // 切換記分世代後才刪舊紀錄，避免清空時刪到別人剛提交的新分數。
    try{
      const records=(await getDocs(recordsRef(code))).docs.filter(d=>(d.data().scoreGeneration||'')===previous);
      for(let i=0;i<records.length;i+=450){
        const batch=writeBatch(db);
        records.slice(i,i+450).forEach(d=>batch.delete(d.ref));
        await batch.commit();
      }
    }catch(e){ console.warn('無法刪除已清空的舊紀錄',e); }
    state.quickDraft={}; state.quickTouched={};
    state.modal=null;
    toast('本局已清除','success');
  } finally { state.busy=false; setLoading(''); }
}

async function closeRoom(){
  if(!isOwner()) return toast('只有房主可以關閉房間');
  if(!confirm('確定關閉房間？關閉後其他人將無法再進入。')) return;
  const code=state.room.code;
  setLoading('關閉房間中');
  try{ await closeRoomData(code); if(state.room?.code===code) leaveRoom(); toast('房間已關閉'); }
  finally{ setLoading(''); }
}
async function closeExpiredRoom(code){
  try{ await closeRoomData(code,true); }catch(e){ console.warn(e); }
  if(state.room?.code===code){ leaveRoom(); render(); }
}
async function closeRoomData(code,expired=false){
  const ref=roomRef(code);
  const closing=await runTransaction(db,async transaction=>{
    const room=(await transaction.get(ref)).data();
    if(!room || room.closed) return false;
    if(expired && roomIsActive(room)) return false;
    if(!expired && room.ownerDeviceId!==deviceId) throw new Error('只有目前的房主可以關閉房間');
    transaction.update(ref,{closed:true});
    return true;
  });
  if(!closing) return;
  try{
    const [players,records]=await Promise.all([getDocsFromServer(playersRef(code)),getDocsFromServer(recordsRef(code))]);
    const docs=[...players.docs,...records.docs];
    for(let i=0;i<docs.length;i+=450){
      const batch=writeBatch(db);
      docs.slice(i,i+450).forEach(snapshot=>batch.delete(snapshot.ref));
      await batch.commit();
    }
    const batch=writeBatch(db);
    batch.delete(ref);
    await batch.commit();
  }catch(error){ console.warn('無法刪除已關閉的房間資料',error); }
}

const last = new URLSearchParams(location.search).get('room') || '';
if(last && /^\d{4}$/.test(last)){ state.screen='room'; subscribeRoom(last); }
if('serviceWorker' in navigator){
  navigator.serviceWorker.register('./sw.js').catch(e=>console.warn('Service worker registration failed',e));
}
setTimeout(()=>{ state.bootReady=true; render(); }, 500);


