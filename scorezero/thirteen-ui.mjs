import {AUTO_LOCK_GRACE_MS,BONUS,CURRENT_SCORING,DEFAULT_ARRANGE_SECONDS,MAX_DECKS,MIDDLE_TYPES,MIN_HAND_SIZE,PILES,RANKS,SIZES,SUITS,bonusLabel,checkLayout,deckCapacity,decksNeeded,defaultBonuses,evaluate,handLabel,minimumDeck,suggest} from './thirteen-engine.mjs?v=beta21';
import {createTransport} from './thirteen-transport.mjs?v=beta21';
import {readPreferences,rememberPreferences} from './score-preferences.mjs?v=beta21';

const $=selector=>document.querySelector(selector);
const table=$('#table');
const code=new URLSearchParams(location.search).get('room')||'';
const transport=/^\d{4}$/.test(code)?createTransport(code):null;
const returnURL=transport?'./?room='+code:'./';
const draftKey='scorezero-13-draft-'+code;
const blank=()=>[[],[],[]];
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const amount=n=>(n>0?'+':'')+n;
const shades=['#a33020','#6941a5','#007658','#3b5f9a','#a32f68','#6f5900','#395482','#00818d','#7b3b1b','#374b67'];
const legacySuits=['★','◆','▲','●','✿','■','☾','✚','⬟','✦'];
const suitColors=['black','red','blue','green'];
const suitNames=['黑桃','紅心','方塊','梅花'];
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
let model,settings,selectedPile=null,piles=blank(),layoutCheck=null,handRound='',settingsOpen=false,middleOpen=false,configuring=false,busy=false,noticeTimer;
let serverClock=null,nextAutoAttempt=0,scoresRequest=0;
let handSort='rank';
try{ if(localStorage.getItem('scorezero-13-hand-sort')==='suit') handSort='suit'; }catch{}
$('#return').href=returnURL;
$('#closeRound').onclick=()=>{
  if(!busy&&model?.game&&confirm('關閉這一局？本局分數不會入帳。')) void send('cancel');
};
$('#checkScores').onclick=async ()=>{
  const dialog=$('#scoreDialog');
  const body=$('#scoreDialogBody');
  const request=++scoresRequest;
  body.textContent='正在讀取分數…';
  dialog.showModal();
  try{
    const players=await transport.readScores();
    if(request!==scoresRequest) return;
    body.innerHTML=players.length?[...players].sort((a,b)=>b.score-a.score).map(({name,score})=>
      `<div class="score-row"><span>${esc(name)}</span><strong class="${scoreClass(score)}">${amount(score)} 點</strong></div>`).join(''):'目前沒有玩家';
  }catch(error){
    if(request===scoresRequest) body.textContent=error.message||'無法讀取分數';
  }
};

function notice(text){
  clearTimeout(noticeTimer);
  $('#message').textContent=text;
  if(text) noticeTimer=setTimeout(()=>{$('#message').textContent='';},3500);
}

function cardHTML(card,active=false,jackpot=false){
  const color=suitColors[card.suit]??'extra';
  const style=card.suit>=4?' style="--shade:'+shades[card.suit-4]+'"':'';
  const suit=SUITS[card.suit]??legacySuits[card.suit-SUITS.length];
  const label=suit+RANKS[card.rank];
  const face=`<span>${RANKS[card.rank]}</span><span class="suit">${suit}</span>`;
  const classes=`playing ${color} ${jackpot?'jackpot':''}`;
  return active?`<button type="button" class="${classes}"${style} data-card="${card.id}" aria-label="${label}">${face}</button>`:
    `<span class="${classes}"${style} aria-label="${label}">${face}</span>`;
}

function initSettings(game){
  const saved=readPreferences('thirteen');
  const previous=game?.players??(Array.isArray(saved.seats)?saved.seats:[]);
  const matching=model.tablePlayers.filter(player=>previous.some(seat=>seat&&
    (game||saved.roomCode===model.code ? seat.id===player.id : seat.name===player.name)));
  const players=game||matching.length>=2?matching:model.tablePlayers.slice(0,4);
  const rules=game?.rules??saved.rules??{};
  const deckMode=rules.deckMode==='custom'&&Number.isInteger(rules.deckCount)&&rules.deckCount>=1&&rules.deckCount<=MAX_DECKS?'custom':'auto';
  settings={
    players:new Set(players.map(player=>player.id)),
    retainJackpot:rules.retainJackpot??true,
    pointsPerUnit:rules.pointsPerUnit??1,
    arrangeSeconds:rules.arrangeSeconds??DEFAULT_ARRANGE_SECONDS,
    deckMode,
    deckCount:deckMode==='custom'?rules.deckCount:null,
    supplementalSuits:new Set(Array.isArray(rules.supplementalSuits)?rules.supplementalSuits:[]),
    middleMode:rules.middleMode??'double',middleExtra:rules.middleExtra??0,
    middleScores:{...rules.middleScores},bonuses:{...defaultBonuses,...rules.bonuses},fillBots:game?.fillBots??saved.fillBots??true
  };
}

function setModel({serverNow,...next}){
  if(model&&next.revision<model.revision) return;
  if(Number.isFinite(serverNow)) serverClock={time:serverNow,at:performance.now()};
  const hadModel=Boolean(model);
  const before=model?.game;
  if(model&&JSON.stringify({...model,revision:next.revision})===JSON.stringify(next)){
    model=next;
    return;
  }
  model=next;
  const game=model.game;
  if(before?.id!==game?.id){configuring=false;nextAutoAttempt=0;}
  if(!settings) initSettings(game);
  if(before?.id!==game?.id||before?.me!==game?.me) loadDraft(game);
  if(game?.piles) piles=game.piles.map(pile=>[...pile]);
  const status=$('.statuses');
  if(status&&before?.stage==='arrange'&&game?.stage==='arrange'&&before.id===game.id&&
    before.me===game.me&&JSON.stringify(before.piles)===JSON.stringify(game.piles)){
    status.outerHTML=statuses(game);
    return;
  }
  render();
  if(before?.stage!==game?.stage) window.scrollTo(0,0);
  if(hadModel&&!configuring) animateUpdate(before,game);
}

function remainingTime(game){
  if(!serverClock) return game.arrangeEndsAt-Date.now();
  return game.arrangeEndsAt-serverClock.time-(performance.now()-serverClock.at);
}

function updateClock(){
  const game=model?.game;
  const timerBar=$('#arrangeTimerBar');
  const visible=game?.stage==='arrange'&&Boolean(game.arrangeEndsAt);
  timerBar.hidden=!visible;
  if(!visible) return;
  const remaining=remainingTime(game);
  const countdown=$('#arrangeClock');
  const text=remaining>0?`剩 ${Math.ceil(remaining/1000)} 秒`:'時間到';
  if(countdown.textContent!==text) countdown.textContent=text;
  timerBar.classList.toggle('urgent',remaining<=5000);
  if(remaining>0||busy||Date.now()<nextAutoAttempt) return;
  const type=remaining<=-AUTO_LOCK_GRACE_MS?'expire':game.me&&!game.piles?'autoLock':null;
  if(!type) return;
  nextAutoAttempt=Date.now()+1100;
  const fields=type==='autoLock'&&judge(game.hand).valid?{piles}:{};
  void send(type,fields);
}

function animateElements(elements,keyframes,duration,interval=0){
  if(reducedMotion.matches) return;
  elements.forEach((element,i)=>element.animate?.(keyframes,{
    duration,delay:Math.min(i,12)*interval,easing:'cubic-bezier(.22,.65,.32,1)',fill:'backwards'
  }));
}

const slideIn=[{transform:'translateY(9px)',opacity:.3},{transform:'translateY(0)',opacity:1}];
const turnCard=[{transform:'perspective(360px) rotateY(-75deg)',opacity:.4},{transform:'none',opacity:1}];

function animateUpdate(before,game){
  if(!game||reducedMotion.matches) return;
  if(game.id!==before?.id){
    animateElements(table.querySelectorAll('.round-panel .playing'),turnCard,330);
    animateElements(table.querySelectorAll('.hand-rack .playing'),slideIn,270,24);
    animateElements(document.querySelectorAll('#arrangeTimerBar:not([hidden])'),slideIn,220);
  }else if(game.stage==='reveal'){
    if(game.revealPile!==before.revealPile||before.stage!=='reveal'){
      animateElements(table.querySelectorAll('.reveal-progress [aria-current]'),slideIn,230);
    }
    for(const seat of table.querySelectorAll('[data-reveal-seat]')){
      const wasOpen=before.visible[seat.dataset.revealSeat]?.cards;
      for(const pile of seat.querySelectorAll('[data-open-pile]')){
        if(!wasOpen?.[pile.dataset.openPile]) animateElements(pile.querySelectorAll('.playing'),turnCard,290,30);
      }
    }
  }else if(game.stage==='done'&&before.stage!=='done'){
    animateElements(table.querySelectorAll('.standings .score-row'),slideIn,260,32);
  }
}

function loadDraft(game){
  selectedPile=null;
  layoutCheck=null;
  handRound=game?.id||'';
  piles=blank();
  try{
    const saved=JSON.parse(localStorage.getItem(draftKey)||'null');
    if(game?.hand&&saved?.round===game.id&&saved.me===game.me) piles=saved.piles;
  }catch{}
}

function saveDraft(){
  try{
    if(model.game?.me) localStorage.setItem(draftKey,JSON.stringify({round:handRound,me:model.game.me,piles}));
  }catch{}
}

function describeDeck(deckCount,suits){
  return `${deckCount} 副牌${suits.length?` ＋ ${suits.map(suit=>SUITS[suit]).join(' ')}`:''}`;
}

function deckSummary(){
  const seats=settings.players.size;
  if(seats<2||seats>10) return {valid:false,text:'請選 2～10 位玩家'};
  const custom=settings.deckMode==='custom';
  const deckCount=custom?settings.deckCount:decksNeeded(seats,settings.retainJackpot);
  const suits=custom?[...settings.supplementalSuits].sort((a,b)=>a-b):[];
  const {available,handSize}=deckCapacity(deckCount,suits,settings.retainJackpot,seats);
  if(handSize<MIN_HAND_SIZE){
    return {valid:false,text:`可發 ${available} 張，${seats} 人至少要 ${seats*MIN_HAND_SIZE} 張。請增加整副牌或額外花色。`};
  }
  return {valid:true,text:`${describeDeck(deckCount,suits)} · 可發 ${available} 張 · 每人發 ${handSize} 張`};
}

function updateDeckSummary(){
  const summary=deckSummary();
  $('#deckCount').textContent=summary.text;
  $('#deckCount').classList.toggle('error',!summary.valid);
  $('[data-action="deal"]').disabled=!summary.valid;
  $('#setupSeatCount').textContent=`已選 ${settings.players.size} 人`;
}

function customDeckHTML(){
  const {deckCount,supplementalSuits}=settings;
  return `<label class="deck-number">完整牌副數
    <select name="deckCount">${Array.from({length:MAX_DECKS},(_,i)=>
      `<option value="${i+1}" ${deckCount===i+1?'selected':''}>${i+1} 副</option>`).join('')}</select>
  </label>
  <fieldset class="suit-options"><legend>額外花色 <span class="muted small">每色 13 張</span></legend>
    ${SUITS.map((symbol,i)=>`<label class="suit-option">
      <input type="checkbox" data-suit="${i}" ${supplementalSuits.has(i)?'checked':''} ${deckCount===MAX_DECKS?'disabled':''}>
      <span class="suit-swatch ${suitColors[i]}" aria-hidden="true">${symbol}</span><span>${suitNames[i]}</span>
    </label>`).join('')}
  </fieldset>`;
}

function setupHTML(){
  if(!model.owner) return '<div class="panel"><h2>等待房主開局</h2><p class="muted">開局後會在這裡收到手牌。</p></div>';
  const players=model.tablePlayers.map(p=>`<label class="seat">
    <input type="checkbox" data-seat="${esc(p.id)}" ${settings.players.has(p.id)?'checked':''}>
    <span>${esc(p.name)}<br><small class="muted">${p.joined?'已進牌桌':'未進牌桌'}</small></span></label>`).join('');
  const bonuses=Object.entries(BONUS).map(([key,[label]])=>`<label>${label}
    <input type="number" min="0" max="999" step="1" inputmode="numeric" data-bonus="${key}" value="${settings.bonuses[key]}" required></label>`).join('');
  const middleScores=Object.entries(MIDDLE_TYPES).map(([key,label])=>`<label>${label}
    <input type="number" min="0" max="999" step="1" inputmode="numeric" data-middle-score="${key}"
      placeholder="—" value="${settings.middleScores[key]??''}"></label>`).join('');
  const summary=deckSummary();
  return `<form id="setup" class="setup">
    <section class="panel setup-seats">
    <div class="row section-title"><h2>參賽玩家</h2><span id="setupSeatCount" class="count-pill">已選 ${settings.players.size} 人</span></div>
    <div class="grid seats">${players}</div>
    <label class="check"><input type="checkbox" name="fillBots" ${settings.fillBots?'checked':''}> 電腦代打尚未進牌桌的玩家</label>
    </section>
    <section class="panel setup-deck">
      <h2>牌組設定</h2>
      <div class="deck-controls">
      <label class="deck-mode">牌組<select name="deckMode">
        <option value="auto" ${settings.deckMode==='auto'?'selected':''}>自動配牌</option>
        <option value="custom" ${settings.deckMode==='custom'?'selected':''}>自訂牌副與花色</option>
      </select></label>
      <div class="custom-deck" id="customDeck" ${settings.deckMode==='auto'?'hidden':''}>${customDeckHTML()}</div>
      </div>
      <label class="check"><input type="checkbox" name="retainJackpot" ${settings.retainJackpot?'checked':''}> 抽出的彩金牌放回牌池</label>
      <div class="stake-setting"><label for="pointsPerUnit">每注點數</label>
        <input id="pointsPerUnit" name="pointsPerUnit" type="number" inputmode="numeric" min="1" max="999999" step="1"
          value="${settings.pointsPerUnit}" required><span>點</span></div>
      <div class="stake-setting"><label for="arrangeSeconds">排牌時間</label>
        <input id="arrangeSeconds" name="arrangeSeconds" type="number" inputmode="numeric" min="10" max="300" step="1"
          value="${settings.arrangeSeconds}" required><span>秒</span></div>
      <p class="deck-summary small ${summary.valid?'':'error'}" id="deckCount" role="status">${summary.text}</p>
    </section>
    <details id="bonusSettings" class="panel accordion bonus-settings" ${settingsOpen?'open':''}><summary>打槍與特殊加分</summary>
      <div class="settings-body">
      <div class="grid fields score-fields">${bonuses}</div>
      <details id="middleSettings" class="accordion middle-settings" ${middleOpen?'open':''}>
      <summary>中墩計分</summary>
      <div class="settings-body">
      <div class="grid fields middle-controls">
        <label>通用算法<select name="middleMode">
          <option value="double" ${settings.middleMode==='double'?'selected':''}>×2</option>
          <option value="add" ${settings.middleMode==='add'?'selected':''}>＋指定注數</option>
        </select></label>
        <label id="middleExtra" ${settings.middleMode==='double'?'hidden':''}>中墩額外加注
          <input type="number" name="middleExtra" min="0" max="999" step="1" inputmode="numeric" value="${settings.middleExtra}"
            ${settings.middleMode==='double'?'disabled':''} required>
        </label>
      </div>
      <p class="muted small">可指定特殊牌型的總注數。留空使用通用算法。</p>
      <div class="grid fields score-fields">${middleScores}</div>
      </div></details>
      </div>
    </details>
    <div class="controls setup-actions"><button class="button" data-action="deal" ${!summary.valid?'disabled':''}>抽彩金並發牌</button></div>
  </form>`;
}

function statuses(game){
  return `<ul class="statuses">${game.players.map(player=>`<li>
    ${esc(player.name)}${player.bot?' · 電腦':''} <small class="${player.locked?'status-ok':'muted'}">${player.locked?'已鎖牌':'排牌中'}</small>
  </li>`).join('')}</ul>`;
}

function judge(hand){
  const missing=piles.flatMap((pile,i)=>pile.length<SIZES[i]?[PILES[i]+'還差 '+(SIZES[i]-pile.length)+' 張']:[]);
  if(missing.length) return {valid:false,text:missing.join('、')};
  try{checkLayout(piles,hand,model.game.rules.scoring===CURRENT_SCORING);return {valid:true,text:'排牌符合規則，可以鎖牌'};}
  catch(error){return {valid:false,text:error.message};}
}

function arrangeHTML(game){
  const own=game.hand;
  const status=statuses(game);
  if(!own) return `<div class="panel">${status}<p class="muted">本局觀戰，全部鎖牌後將公開結果。</p></div>`;
  const locked=Boolean(game.piles);
  const extras=game.players.find(player=>player.id===game.me).handSize-MIN_HAND_SIZE;
  const lookup=new Map(own.map(card=>[card.id,card]));
  const check=judge(own);
  const marked=card=>card.rank===game.jackpot.rank;
  const placed=new Set(piles.flat());
  const available=own.filter(card=>!placed.has(card.id)).sort((a,b)=>
    handSort==='suit'?a.suit-b.suit||b.rank-a.rank:b.rank-a.rank||a.suit-b.suit);
  return `<section class="felt">
    <div class="row"><h2>我的牌墩</h2><span class="muted small">${locked?(extras?'已棄 '+extras+' 張':'已鎖牌'):'先選牌墩，再點手牌'}</span></div>
    <div class="arrange-piles">${piles.map((pile,i)=>{
      const cards=pile.map(id=>lookup.get(id));
      const type=cards.length===SIZES[i]?
        handLabel(evaluate(cards,game.rules.scoring===CURRENT_SCORING),i,game.jackpot.rank):pile.length+'/'+SIZES[i];
      return `<div class="pile ${!locked&&selectedPile===i?'pile-selected':''}" data-arrange-pile="${i}">
        <h3 class="row">${PILES[i]} <span class="pile-type">${type}</span></h3>
        ${locked?'':`<button type="button" class="pile-target" data-pile="${i}" aria-label="選${PILES[i]}" aria-pressed="${selectedPile===i}"></button>`}
        <div class="rack">${cards.map(card=>cardHTML(card,!locked,marked(card))).join('')}</div></div>`;
    }).join('')}</div>
    ${!locked?`<div class="row hand-count">
      <p class="hand-label">待排 ${available.length} 張${extras?` <small class="muted">· 鎖牌時棄 ${extras} 張</small>`:''}</p>
      <div class="sort-buttons" role="group" aria-label="待排手牌排序">
        <button type="button" class="button secondary" data-sort="rank" aria-pressed="${handSort==='rank'}">由大到小</button>
        <button type="button" class="button secondary" data-sort="suit" aria-pressed="${handSort==='suit'}">同花色分組</button>
      </div>
    </div>
      <div class="rack hand-rack" aria-label="待排手牌" ${available.length?'':'hidden'}>${available.map(card=>cardHTML(card,true,marked(card))).join('')}</div>`:''}
    <div class="controls arrange-actions">
      ${locked?`<button class="button secondary" data-action="unlock">撤回鎖牌</button>`:`
        <button class="button secondary" data-action="suggest">建議排牌</button>
        <button class="button secondary" data-action="clear">清空</button>
        <button class="button secondary" data-action="check">檢查排牌</button>
        <button class="button" data-action="lock" ${!check.valid?'disabled':''}>${extras?'鎖牌並棄 '+extras+' 張':'鎖牌'}</button>`}
    </div>
    ${!locked&&layoutCheck?`<p class="layout-check small ${layoutCheck.valid?'status-ok':'error'}" role="status">${esc(layoutCheck.text)}</p>`:''}
  </section><section class="panel roster"><h2>玩家進度</h2>${status}</section>`;
}

function openPiles(game,hand){
  return PILES.map((name,i)=>{
    const cards=hand?.cards[i];
    if(!cards) return `<div class="pile closed" data-closed-pile="${i}">
      <h3>${name}</h3>
      <div class="rack" aria-label="${SIZES[i]} 張未亮牌">
        ${'<span class="playing card-back" aria-hidden="true">♠</span>'.repeat(SIZES[i])}
      </div>
    </div>`;
    return `<div class="pile" data-open-pile="${i}">
      <h3>${name} · ${handLabel(hand.values[i],i,game.jackpot.rank)}</h3>
      <div class="rack">${cards.map(card=>cardHTML(card,false,card.rank===game.jackpot.rank)).join('')}</div>
    </div>`;
  }).join('');
}

function revealHTML(game){
  const index=game.revealPile;
  const pile=PILES[index];
  const count=game.players.filter(player=>player.revealed).length;
  const complete=count===game.players.length;
  const last=index===PILES.length-1;
  return `<section class="panel">
    <div class="row section-title"><h2>開牌 · ${pile}</h2><span class="count-pill">已亮 ${count}／${game.players.length} 人</span></div>
    <ol class="reveal-progress" aria-label="亮牌進度">${PILES.map((name,i)=>
      `<li class="${i<index||complete&&last?'is-open':''}" ${i===index?'aria-current="step"':''}>${name}</li>`).join('')}</ol>
    ${model.owner?`<div class="controls">
      ${complete?'':'<button class="button secondary" data-action="forceReveal">強制本墩全亮</button>'}
      ${last?`<button class="button" data-action="settle" ${!complete?'disabled':''}>結算本局</button>`:''}
    </div>`:''}
    <div class="open-board">
      ${game.players.map(player=>{
        const hand=game.visible[player.id];
        const mine=player.id===game.me;
        return `<section class="open-seat" data-reveal-seat="${esc(player.id)}">
           <div class="row open-seat-heading"><h3>${esc(player.name)}${player.bot?' <small class="muted">電腦</small>':''}</h3>
            ${player.revealed?`<span class="status-ok small">已亮${pile}</span>`:mine?
              `<button class="button" data-action="reveal">亮我的${pile}</button>`:model.owner?
              `<button class="button secondary" data-action="forceReveal" data-player="${esc(player.id)}">強制開牌</button>`:
              '<span class="muted small">等待開牌</span>'}
          </div>
          ${openPiles(game,hand)}
        </section>`;
      }).join('')}
    </div>
  </section>`;
}

const scoreClass=points=>points>0?'pos':points<0?'neg':'muted';
const signed=(points,side)=>points?points*side:0;

function duelPiles(pair,names,side){
  return pair.piles.map((pile,i)=>{
    const winner=pile.winner?esc(names.get(pile.winner))+'勝':'平手';
    const awards=pile.awards?.map(({id,bonus,points})=>
      `<li>${esc(names.get(id))} · ${bonusLabel(bonus,i)} ${amount(points)} 注</li>`).join('');
    const score=signed(pile.score,side);
    return `<div class="score-row">
      <div><span>${PILES[i]} · ${winner}${pile.bonus?' · '+bonusLabel(pile.bonus,i):''}</span>
        ${awards?`<ul class="score-awards muted small">${awards}</ul>`:''}
      </div>
      <strong class="${scoreClass(score)}">${amount(score)} 注</strong>
    </div>`;
  }).join('');
}

function duelHTML(pair,player,names,homeRun){
  const side=player===pair.left?1:-1;
  const opponent=names.get(side===1?pair.right:pair.left);
  const total=signed(pair.score,side);
  const sweep=signed(pair.sweepBonus,side);
  const home=signed(pair.homeRunBonus,side);
  const isHomeRun=pair.isHomeRun??Boolean(homeRun&&pair.sweep===homeRun);
  return `<details class="accordion detail"><summary>
      <span>對 ${esc(opponent)}</span><strong class="${scoreClass(total)}">${amount(total)} 注</strong></summary>
    <div class="duel-body">
      ${duelPiles(pair,names,side)}
      ${pair.sweep&&(!isHomeRun||sweep)?`<div class="score-row"><span>打槍</span><strong class="${scoreClass(sweep)}">${amount(sweep)} 注</strong></div>`:''}
      ${isHomeRun?`<div class="score-row"><span>全壘打</span><strong class="${scoreClass(home)}">${amount(home)} 注</strong></div>`:''}
    </div>
  </details>`;
}

function resultHTML(game){
  const {totals,pairs,hands,homeRun}=game.result;
  const stake=game.rules.pointsPerUnit??1;
  const names=new Map(game.players.map(({id,name})=>[id,name]));
  const standings=[...game.players].sort((a,b)=>totals[b.id]-totals[a.id]);
  const boards=game.players.map(({id,name})=>`<section class="open-seat">
    <div class="row open-seat-heading"><h3>${esc(name)}</h3>
      <strong class="count-pill ${scoreClass(totals[id])}">${amount(totals[id])} 注</strong></div>
    ${openPiles(game,hands[id])}
    <div class="seat-duels"><h4>對局明細</h4>
      ${pairs.filter(pair=>pair.left===id||pair.right===id).map(pair=>duelHTML(pair,id,names,homeRun)).join('')}
    </div>
  </section>`).join('');
  return `<section class="panel result-panel"><div class="row section-title"><h2>本局結算</h2>
    <span class="count-pill">已計入 ScoreZero</span></div>
    <p class="muted small result-stake">每注 ${stake} 點</p>
    ${homeRun?`<p class="home-run">全壘打 · ${esc(names.get(homeRun))}</p>`:''}
    <div class="standings">${standings.map(({id,name})=>`<div class="score-row">
      <span>${esc(name)}</span><div class="converted-score"><strong class="${scoreClass(totals[id])}">${amount(totals[id]*stake)} 點</strong>
      <small class="muted">${amount(totals[id])} 注</small></div>
    </div>`).join('')}</div>
    ${model.owner?`<div class="controls result-actions">
      <button class="button secondary" data-action="next">設定牌局</button>
      <button class="button" data-action="dealAgain">抽彩金並發牌</button>
      <a class="button secondary" href="${returnURL}">回到 ScoreZero</a>
    </div>`:`<div class="controls"><a class="button secondary" href="${returnURL}">回到 ScoreZero</a></div>`}
  </section><section class="panel"><h2>亮牌與對局明細</h2><div class="open-board">${boards}</div></section>`;
}

function render(){
  if(!model) return;
  const {game}=model;
  $('#room').textContent=model.roomName+' · 房號 '+model.code;
  $('#checkScores').hidden=false;
  $('#closeRound').hidden=!model.owner||!game||game.stage==='done'||configuring;
  if(!game||configuring){
    table.innerHTML=setupHTML();
    const details=$('#bonusSettings');
    const middle=$('#middleSettings');
    if(details) details.ontoggle=()=>{if(details.isConnected) settingsOpen=details.open;};
    if(middle) middle.ontoggle=()=>{if(middle.isConnected) middleOpen=middle.open;};
  }else{
    const {deckCount,supplementalSuits,extraSuits,retainJackpot,handSize}=game.rules;
    const deckDescription=deckCount?`${describeDeck(deckCount,supplementalSuits??[])} · ${SUITS.length} 種花色`:`${SUITS.length+(extraSuits??0)} 種花色`;
    const jackpot=`<div class="panel row round-panel"><div><h2>第 ${game.number} 局</h2>
      <p class="small round-deck">${deckDescription}${handSize?` · 每人 ${handSize} 張`:''} · 每注 ${game.rules.pointsPerUnit??1} 點</p>
      <p class="small muted">彩金點數 ${RANKS[game.jackpot.rank]} · ${retainJackpot?'彩金牌放回':'彩金牌移出'}</p></div>
      ${cardHTML(game.jackpot,false,true)}</div>`;
    const play=game.stage==='done'?resultHTML(game):game.stage==='reveal'?revealHTML(game):arrangeHTML(game);
    table.innerHTML=jackpot+play;
  }
  reflectBusy();
  updateClock();
}

function reflectBusy(){
  table.toggleAttribute('aria-busy',busy);
  if(busy) table.setAttribute('aria-busy','true');
  $('#closeRound').disabled=busy;
  for(const button of table.querySelectorAll('button[data-action]')){
    if(busy) button.setAttribute('aria-disabled','true');
    else button.removeAttribute('aria-disabled');
  }
}

async function sync(){
  try{
    setModel(await transport.send({type:'read'}));
  }catch(error){
    if(!model) table.textContent=error.message;
    else notice(error.message);
  }
}

async function send(type,fields={}){
  if(busy) return;
  busy=true;
  reflectBusy();
  try{
    const input={type,round:model.game?.id,pile:model.game?.revealPile,...fields};
    const data=await transport.send(input);
    if(type==='deal'&&data.game&&data.game.id!==input.round){
      const {players,rules,fillBots}=data.game;
      rememberPreferences('thirteen',{roomCode:data.code,seats:players.map(({id,name})=>({id,name})),rules,fillBots});
    }
    setModel(data);
    notice('');
  }catch(error){notice(error.message);}
  finally{busy=false;reflectBusy();}
}

table.addEventListener('input',event=>{
  const control=event.target;
  if(control.dataset.bonus){settings.bonuses[control.dataset.bonus]=control.valueAsNumber;return;}
  if(control.dataset.middleScore){
    if(control.value==='') delete settings.middleScores[control.dataset.middleScore];
    else settings.middleScores[control.dataset.middleScore]=control.valueAsNumber;
    return;
  }
  if(control.name==='middleExtra') settings.middleExtra=control.valueAsNumber;
  if(control.name==='middleMode'){
    settings.middleMode=control.value;
    $('#middleExtra').hidden=control.value==='double';
    const extra=$('[name="middleExtra"]');
    extra.disabled=control.value==='double';
    if(extra.disabled&&(!Number.isInteger(settings.middleExtra)||settings.middleExtra<0||settings.middleExtra>999)){
      extra.value='0';
      settings.middleExtra=0;
    }
  }
  if(control.name==='retainJackpot') settings.retainJackpot=control.checked;
  if(control.name==='pointsPerUnit') settings.pointsPerUnit=control.valueAsNumber;
  if(control.name==='arrangeSeconds') settings.arrangeSeconds=control.valueAsNumber;
  if(control.name==='fillBots') settings.fillBots=control.checked;
  if(control.name==='deckMode'){
    settings.deckMode=control.value;
    const custom=$('#customDeck');
    custom.hidden=control.value==='auto';
    if(!custom.hidden&&settings.deckCount===null){
      const suggested=minimumDeck(Math.max(2,settings.players.size),settings.retainJackpot);
      settings.deckCount=suggested.deckCount;
      settings.supplementalSuits=new Set(suggested.supplementalSuits);
      custom.innerHTML=customDeckHTML();
    }
  }
  if(control.name==='deckCount'){
    settings.deckCount=Number(control.value);
    if(settings.deckCount===MAX_DECKS) settings.supplementalSuits.clear();
    for(const suit of table.querySelectorAll('[data-suit]')){
      suit.disabled=settings.deckCount===MAX_DECKS;
      suit.checked=settings.supplementalSuits.has(Number(suit.dataset.suit));
    }
  }
  if(control.dataset.suit!=null){
    const suit=Number(control.dataset.suit);
    if(control.checked) settings.supplementalSuits.add(suit);
    else settings.supplementalSuits.delete(suit);
  }
  if(control.dataset.seat){
    if(control.checked) settings.players.add(control.dataset.seat);
    else settings.players.delete(control.dataset.seat);
  }
  if($('#deckCount')) updateDeckSummary();
});

table.addEventListener('invalid',event=>{
  if(event.target.closest('#middleSettings')) $('#middleSettings').open=true;
  if(event.target.closest('#bonusSettings')) $('#bonusSettings').open=true;
},true);

table.addEventListener('submit',event=>{
  event.preventDefault();
  if(!deckSummary().valid) return;
  const {players,fillBots,retainJackpot,pointsPerUnit,arrangeSeconds,deckMode,deckCount,supplementalSuits,middleMode,middleExtra,middleScores,bonuses}=settings;
  void send('deal',{players:[...players],fillBots,rules:{retainJackpot,pointsPerUnit,arrangeSeconds,deckMode,deckCount,supplementalSuits:[...supplementalSuits],
    middleMode,middleExtra,middleScores,bonuses}});
});

table.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button||busy) return;
  if(button.dataset.sort){
    handSort=button.dataset.sort;
    try{localStorage.setItem('scorezero-13-hand-sort',handSort);}catch{}
    render();
    table.querySelector('[data-sort="'+handSort+'"]')?.focus({preventScroll:true});
    return;
  }
  if(button.dataset.pile!=null){
    selectedPile=Number(button.dataset.pile);
    for(const target of table.querySelectorAll('[data-pile]')){
      const selected=target===button;
      target.setAttribute('aria-pressed',selected);
      target.parentElement.classList.toggle('pile-selected',selected);
    }
    return;
  }
  if(button.dataset.card!=null){
    const id=Number(button.dataset.card);
    const origin=piles.findIndex(pile=>pile.includes(id));
    if(origin>=0) piles[origin]=piles[origin].filter(card=>card!==id);
    else {
      if(selectedPile===null) return notice('請先選擇頭墩、中墩或尾墩');
      if(piles[selectedPile].length>=SIZES[selectedPile]) return notice(PILES[selectedPile]+'已滿，先拿下一張牌或選其他墩');
      piles[selectedPile].push(id);
    }
    layoutCheck=null;
    notice('');
    saveDraft();
    render();
    animateElements(table.querySelectorAll('[data-card="'+id+'"]'),slideIn,185);
    return;
  }
  const action=button.dataset.action;
  if(action==='suggest'||action==='clear'){
    const {hand,rules,jackpot}=model.game;
    piles=action==='suggest'?suggest(hand,rules.scoring===CURRENT_SCORING,{jackpot:jackpot.rank,rules}):blank();
    selectedPile=null;
    layoutCheck=null;
    saveDraft();
    render();
  }
  if(action==='check'){ layoutCheck=judge(model.game.hand);render(); }
  if(action==='lock') void send('lock',{piles});
  if(action==='unlock') void send('unlock');
  if(action==='reveal'||action==='settle') void send(action);
  if(action==='forceReveal') void send(action,{player:button.dataset.player});
  if(action==='next'){
    initSettings(model.game);
    configuring=true;
    render();
    window.scrollTo(0,0);
  }
  if(action==='dealAgain') void send('deal',{again:true});
});

if(transport){
  window.setInterval(updateClock,250);
  const open=new URLSearchParams(location.search).get('open')==='1';
  if(open){
    transport.send({type:'open'}).then(data=>{
      history.replaceState(null,'','?room='+code);
      setModel(data);
      transport.watch(sync);
    }).catch(error=>{table.textContent=error.message;});
  }else{
    transport.watch(sync);
    void sync();
  }
}else table.textContent='請先從 ScoreZero 房間進入十三支。';
