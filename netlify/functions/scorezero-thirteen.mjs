import {randomBytes} from 'node:crypto';
import {getStore} from '@netlify/blobs';
import {initializeApp} from 'firebase/app';
import * as firestore from 'firebase/firestore/lite';
import {firebaseConfig} from '../../scorezero/firebase-config.mjs';
import {createThirteenService} from '../scorezero-thirteen-service.mjs';

const db=firestore.getFirestore(initializeApp(firebaseConfig));
firestore.setLogLevel('silent');
let siteKey;
async function loadKey(){
  if(siteKey) return siteKey;
  const store=getStore({name:'scorezero-thirteen-private',consistency:'strong'});
  const name='deck-encryption-v1';
  let encoded=await store.get(name);
  if(!encoded){
    const candidate=randomBytes(32).toString('base64');
    const result=await store.set(name,candidate,{onlyIfNew:true});
    encoded=result.modified?candidate:await store.get(name);
  }
  const key=Buffer.from(encoded??'','base64');
  if(key.length!==32) throw new Error('The deck key is unavailable');
  siteKey=key;
  return key;
}

export default createThirteenService({db,firestore,loadKey});
