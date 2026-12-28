import {runTransaction,serverTimestamp} from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js';

const HEARTBEAT_MS=26000;
const ONLINE_MS=70000;

export function presenceUntil(player){
  if(!player.playerDeviceId||player.presence?.device!==player.playerDeviceId) return 0;
  const seen=player.presence.seenAt?.toMillis?.();
  return Number.isFinite(seen)?seen+ONLINE_MS:0;
}

export function startPresence(getSeat,device){
  let stopped=false,pending=false,lastPing=-Infinity;
  const ping=async ()=>{
    if(stopped||pending||navigator.onLine===false||performance.now()-lastPing<HEARTBEAT_MS-3500) return;
    const seat=getSeat();
    if(!seat) return;
    lastPing=performance.now();
    pending=true;
    try{
      await runTransaction(seat.firestore,async transaction=>{
        const player=(await transaction.get(seat)).data();
        if(stopped||player?.playerDeviceId!==device) return;
        const previous=presenceUntil(player)-ONLINE_MS;
        const age=Date.now()-previous;
        if(age<0||age>=HEARTBEAT_MS-3500){
          transaction.update(seat,{presence:{device,seenAt:serverTimestamp()}});
        }
      },{maxAttempts:2});
    }catch{/* A failed heartbeat expires unless a later heartbeat succeeds. */}
    finally{pending=false;}
  };
  const interval=setInterval(ping,HEARTBEAT_MS);
  const onVisible=()=>{if(!document.hidden) void ping();};
  window.addEventListener('online',ping);
  document.addEventListener('visibilitychange',onVisible);
  return {
    ping,
    stop(){
      stopped=true;
      clearInterval(interval);
      window.removeEventListener('online',ping);
      document.removeEventListener('visibilitychange',onVisible);
    }
  };
}
