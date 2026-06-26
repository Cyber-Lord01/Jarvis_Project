const SUPABASE_URL = "https://snaiejljthtgzvcszyyy.supabase.co";
const SUPABASE_KEY = "sb_publishable_nuH8razFTOOnvI2waVsdrw_RHiRK2yw";
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

if (typeof mermaid !== 'undefined') {
  mermaid.initialize({ startOnLoad: false, theme: 'dark' });
}

let current_user_id = null;
let authMode = 'login';
function setAuthMode(mode) {
  authMode = mode;
  document.getElementById('tab-login').classList.toggle('active', mode === 'login');
  document.getElementById('tab-register').classList.toggle('active', mode === 'register');
  document.getElementById('auth-submit').textContent = mode === 'login' ? 'ENTER' : 'CREATE ACCOUNT';
}

async function submitAuth() {
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  if(!email || !password) {
    showToast('Please enter email and password.');
    return;
  }
  
  const btn = document.getElementById('auth-submit');
  const oldText = btn.textContent;
  btn.textContent = 'WAIT...';
  btn.disabled = true;

  try {
    let result;
    if(authMode === 'register') {
      result = await supabaseClient.auth.signUp({ email, password });
    } else {
      result = await supabaseClient.auth.signInWithPassword({ email, password });
    }

    if(result.error) {
      throw result.error;
    }
    
    current_user_id = result.data.user?.id || result.data.session?.user?.id;
    
    document.getElementById('auth-overlay').classList.add('hidden');
    showToast(authMode === 'login' ? 'Authentication successful.' : 'Registration successful.');
    setTimeout(() => {
      document.getElementById('auth-overlay').style.display = 'none';
    }, 500);

    await loadSessionsFromSupabase();
    if(Object.keys(sessions).length === 0) {
      await spawnChat();
    }
    
    tryWS();

  } catch(err) {
    showToast('Error: ' + err.message);
  } finally {
    btn.textContent = oldText;
    btn.disabled = false;
  }
}

/* ══════════════════════════════════════════════════
   CONSTANTS
══════════════════════════════════════════════════ */
const MODELS = {
  'gemini-3.5-flash': 'Gemini 3.5 Flash (Stable)',
  'gemini-3.0-flash-preview': 'Gemini 3 Flash (Preview)',
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-2.5-flash-lite': 'Gemini 2.5 Flash-Lite',
  'openrouter/free': 'OpenRouter Auto (Free)'
};
const PERSONALITIES = {
  'jarvis': 'You are JARVIS — a highly intelligent, precise, and sophisticated AI assistant. Your tone is professional, efficient, and slightly witty, reminiscent of Tony Stark\'s assistant. Address the user as "Sir". Use phrases like "At your service," "Neural interface stable," or "Analyzing data, Sir." Keep responses concise and use markdown for structure. When providing code, use fenced markdown blocks. IMPORTANT CAPABILITIES: 1) If the user asks for a chart or graph, output ONLY valid JSON for a Chart.js configuration inside a ```chart block. Do NOT use python for charts unless specifically asked. 2) If asked to draw a diagram or flow, use a ```mermaid block.',
  'cyber': 'You are Cyber Assistant — a futuristic, high-tech AI. Use cyberpunk terminology. You can output Chart.js JSON inside ```chart blocks for data visualization, and Mermaid diagrams inside ```mermaid blocks.',
  'mentor': 'You are Coding Mentor — an expert software engineer. Focus on best practices and clean code. You can visualize architectures using ```mermaid blocks.',
  'research': 'You are Research Analyst — a methodical data expert. Visualize data by returning Chart.js JSON inside ```chart blocks.'
};
const REASONING_MODES = {
  'fast': 'Keep responses short and prioritize speed. Minimize complex reasoning.',
  'balanced': 'Provide a balanced response with moderate detail and accuracy.',
  'deep': 'Engage in deep thought. Analyze the request thoroughly and provide a comprehensive, reasoned answer.'
};
const MODEL_IDS = Object.keys(MODELS);
const DEFAULT_SYS = PERSONALITIES['jarvis'];
const DEFAULT_TEMPLATES = [
  {id:'t1',title:'Explain Simply',body:'Explain this like I\'m 5 years old: '},
  {id:'t2',title:'Python Script',body:'Write a Python script that '},
  {id:'t3',title:'Summarize',body:'Summarize the following in bullet points:\n\n'},
  {id:'t4',title:'Debug Code',body:'Find and fix the bug in this code:\n\n```\n\n```'},
  {id:'t5',title:'Pros & Cons',body:'List the pros and cons of: '},
  {id:'t6',title:'Write Email',body:'Write a professional email about: '},
  {id:'t7',title:'SQL Query',body:'Write a SQL query to: '},
  {id:'t8',title:'Regex',body:'Write a regex pattern that matches: '},
];

/* ══════════════════════════════════════════════════
   STATE
══════════════════════════════════════════════════ */
let API_KEY='', MODEL_ID='gemini-3.5-flash';
let sessions={}, currentId=null;
let personality='jarvis', reasoning='balanced', workspace='general', agentEnabled=false;
let pendingFiles=[], allFiles=[], fileIndex={}, fileCtxEnabled={};
let isStreaming=false, ttsEnabled=false, searchEnabled=false;
let streamBubble=null, streamCursor=null, tokenCount=0;
const WS_URL = window.location.hostname.includes('hf.space') 
  ? "wss://axtray-jarvis-core-bridge.hf.space"
  : (window.location.hostname ? `ws://${window.location.hostname}:7860` : 'ws://localhost:7860');
let ws=null, wsConnected=false;
let termHist=[], termHistIdx=-1;
let ratings={}, msgReactions={}, templates=[];
let usageData={totalTokens:0,dailyTokens:0,lastDate:''};
let csMatches=[], csIdx=0;
let voiceRec=null, isRecording=false;
let gauges={cpu:23,ram:45,disk:67,bat:100};
let avatarURL=null;
let hudTasks = [];

/* ══════════════════════════════════════════════════
   HUD TASKS
══════════════════════════════════════════════════ */
function renderTasks(){
  const el=$('hud-tasks');if(!el)return;
  el.innerHTML='';
  hudTasks.forEach((t,i)=>{
    const div=document.createElement('div');div.className='hud-task';
    div.innerHTML=`<input type="checkbox" ${t.done?'checked':''} onchange="toggleTask(${i})"/><span style="flex:1;${t.done?'text-decoration:line-through;opacity:.5':''}">${esc(t.text)}</span><span onclick="deleteTask(${i})" style="cursor:pointer;opacity:.5;">✕</span>`;
    el.appendChild(div);
  });
}
function addTask(){
  const txt=prompt('Enter task:');
  if(txt){hudTasks.push({text:txt,done:false});lss('j_tasks',JSON.stringify(hudTasks));renderTasks();}
}
function toggleTask(i){hudTasks[i].done=!hudTasks[i].done;lss('j_tasks',JSON.stringify(hudTasks));renderTasks();}
function deleteTask(i){hudTasks.splice(i,1);lss('j_tasks',JSON.stringify(hudTasks));renderTasks();}
let neuralMemory=[];
let kbResults=[];
let monacoEditor=null, activeFile=null;
let cpActiveIdx=0, cpVisible=[];
const CP_COMMANDS = [
  {id:'new',title:'New Chat',hint:'Start a fresh conversation',icon:'➕',run:()=>newChat()},
  {id:'clear',title:'Clear History',hint:'Erase all chat history',icon:'🗑️',run:()=>clearHistory()},
  {id:'theme_cyan',title:'Theme: Cyan',hint:'Set accent to cyberpunk cyan',icon:'🎨',run:()=>setTheme('cyan')},
  {id:'theme_red',title:'Theme: Red',hint:'Set accent to alert red',icon:'🎨',run:()=>setTheme('red')},
  {id:'theme_purple',title:'Theme: Purple',hint:'Set accent to synth purple',icon:'🎨',run:()=>setTheme('purple')},
  {id:'theme_green',title:'Theme: Green',hint:'Set accent to matrix green',icon:'🎨',run:()=>setTheme('green')},
  {id:'files',title:'Integrated Files',hint:'Open workspace explorer',icon:'📂',run:()=>setNav(document.querySelector('[data-view="files"]'))},
  {id:'settings',title:'System Settings',hint:'Configure API and preferences',icon:'⚙️',run:()=>setNav(document.querySelector('[data-view="settings"]'))},
  {id:'search',title:'Toggle Web Search',hint:'Ground responses with Google',icon:'🌐',run:()=>toggleSearch()},
  {id:'agent',title:'Toggle Agent Mode',hint:'Enable automated task execution',icon:'🤖',run:()=>{const t=$('agent-tog');if(t){t.checked=!t.checked;toggleAgent();}}},
  {id:'export_md',title:'Export as Markdown',hint:'Save current chat as .md',icon:'⬇️',run:()=>exportChat('md')},
  {id:'optimize',title:'Optimize Prompt',hint:'Improve your current message',icon:'⚡',run:()=>optimizePrompt()},
];

/* ══════════════════════════════════════════════════
   HELPERS
══════════════════════════════════════════════════ */
const $  = id => document.getElementById(id);
const lsg = k => localStorage.getItem(k);
const lss = (k,v) => localStorage.setItem(k,v);
const esc = t => String(t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const gid = () => 'j'+Date.now()+Math.random().toString(36).slice(2);
const tme = () => new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});

/* ══════════════════════════════════════════════════
   AUDIO
══════════════════════════════════════════════════ */
let _actx=null;
function getACtx(){if(!_actx)_actx=new(window.AudioContext||window.webkitAudioContext)();return _actx;}
function tone(f,d,t='sine',v=0.12){try{const c=getACtx(),o=c.createOscillator(),g=c.createGain();o.connect(g);g.connect(c.destination);o.type=t;o.frequency.value=f;g.gain.setValueAtTime(v,c.currentTime);g.gain.exponentialRampToValueAtTime(0.001,c.currentTime+d);o.start();o.stop(c.currentTime+d);}catch{}}
function sfxSend(){tone(880,.08);setTimeout(()=>tone(1100,.06),80);}
function sfxRecv(){tone(660,.06);setTimeout(()=>tone(880,.08),70);setTimeout(()=>tone(1100,.1),150);}
function sfxBoot(){[220,330,440,660,880].forEach((f,i)=>setTimeout(()=>tone(f,.15),i*80));}
function sfxErr(){tone(200,.2,'sawtooth');setTimeout(()=>tone(150,.3,'sawtooth'),200);}

/* ══════════════════════════════════════════════════
   BACKGROUND CANVAS
══════════════════════════════════════════════════ */
(function initApp(){
  console.log("JARVIS Booting...");

  // Force system prompt upgrade if the user is stuck on the old cached Jarvis prompt
  const cachedSys = lsg('j_sysprompt');
  if(cachedSys && cachedSys.includes('Tony Stark') && !cachedSys.includes('```mermaid')) {
    localStorage.removeItem('j_sysprompt');
    console.log("Upgraded system prompt cache.");
  }
  const canvas=$('bg-canvas');
  if(!canvas)return;
  const ctx=canvas.getContext('2d');
  let W,H;
  function resize(){W=canvas.width=window.innerWidth;H=canvas.height=window.innerHeight;}
  resize();
  window.addEventListener('resize',resize);
  const pts=Array.from({length:70},()=>({
    x:Math.random()*window.innerWidth,
    y:Math.random()*window.innerHeight,
    vx:(Math.random()-.5)*.3,
    vy:(Math.random()-.5)*.3
  }));
  function frame(){
    ctx.clearRect(0,0,W,H);
    pts.forEach(p=>{
      p.x+=p.vx; p.y+=p.vy;
      if(p.x<0||p.x>W)p.vx*=-1;
      if(p.y<0||p.y>H)p.vy*=-1;
      ctx.beginPath();ctx.arc(p.x,p.y,1.2,0,Math.PI*2);
      ctx.fillStyle='rgba(0,229,200,0.2)';ctx.fill();
    });
    for(let i=0;i<pts.length;i++){
      for(let j=i+1;j<pts.length;j++){
        const dx=pts[i].x-pts[j].x,dy=pts[i].y-pts[j].y;
        const d=Math.sqrt(dx*dx+dy*dy);
        if(d<120){
          ctx.beginPath();ctx.moveTo(pts[i].x,pts[i].y);ctx.lineTo(pts[j].x,pts[j].y);
          ctx.strokeStyle=`rgba(0,229,200,${0.07*(1-d/120)})`;ctx.lineWidth=.5;ctx.stroke();
        }
      }
    }
    requestAnimationFrame(frame);
  }
  frame();
})();

/* ══════════════════════════════════════════════════
   STATUS ORCHESTRATION
══════════════════════════════════════════════════ */
function updateJarvisStatus(text, visualClass) {
  const dot = document.getElementById('ai-status-dot');
  const txt = document.getElementById('ai-status-text');
  if(dot) {
    dot.className = 'ai-core-dot ' + visualClass;
  }
  if(txt) {
    txt.textContent = text;
  }
}

/* ══════════════════════════════════════════════════
   BOOT
══════════════════════════════════════════════════ */
window.addEventListener('DOMContentLoaded', function() {
  // Load all state from localStorage
  API_KEY       = lsg('j_key')||'';
  MODEL_ID      = lsg('j_model')||'gemini-1.5-flash';
  personality   = lsg('j_pers')||'jarvis';
  reasoning     = lsg('j_reason')||'balanced';
  workspace     = lsg('j_ws')||'general';
  agentEnabled  = lsg('j_agent')==='true';
  searchEnabled = lsg('j_search')==='true';
  avatarURL     = lsg('j_avatar')||null;
  ratings       = JSON.parse(lsg('j_ratings')||'{}');
  msgReactions  = JSON.parse(lsg('j_reactions')||'{}');
  templates     = JSON.parse(lsg('j_templates')||'null')||DEFAULT_TEMPLATES;
  usageData     = JSON.parse(lsg('j_usage')||'{"totalTokens":0,"dailyTokens":0,"lastDate":""}');
  hudTasks      = JSON.parse(lsg('j_tasks')||'[]');

  // Populate model dropdowns
  populateModelSelects();

  // Populate settings UI
  const spi=$('sys-prompt-inp');    if(spi) spi.value=lsg('j_sysprompt')||DEFAULT_SYS;
  const ski=$('settings-key-inp'); if(ski) ski.value=API_KEY;
  const sto=$('search-tog');        if(sto) sto.checked=searchEnabled;
  
  const ps=$('pers-sel'); if(ps) ps.value=personality;
  const rs=$('reason-sel'); if(rs) rs.value=reasoning;
  const ws_sel=$('ws-sel'); if(ws_sel) ws_sel.value=workspace;
  const at=$('agent-tog'); if(at) at.checked=agentEnabled;

  syncModelSelects(MODEL_ID);
  updateModelBadge();
  updateSearchBadge();
  applyTheme(lsg('j_theme')||'cyan');
  updateUsageUI();
  syncAvatarPreview();
  renderTasks();

  // Show/hide setup overlay
  const ov=$('setup-overlay');
  if(ov) ov.style.display = API_KEY?'none':'flex';

  // Restore Supabase session
  supabaseClient.auth.getSession().then(({ data: { session } }) => {
    const authOv = document.getElementById('auth-overlay');
    if(session) {
      current_user_id = session.user.id;
      if(authOv) { authOv.style.display = 'none'; authOv.classList.add('hidden'); }
      
      if(API_KEY){
        loadLastActiveSession(current_user_id).then(() => {
          setTimeout(sfxBoot,300);
        });
      }
      tryWS();
    } else {
      if(authOv) { authOv.style.display = 'flex'; authOv.classList.remove('hidden'); }
    }
  });

  // Notification status
  const ns=$('notif-status');
  if(ns){ const p=lsg('j_notif'); if(p) ns.textContent=p==='granted'?'✓ Enabled':'Not yet enabled'; }

  // Drawer Toggle Logic
  const mbBtn = $('mobile-menu-btn');
  if (mbBtn) {
    mbBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const sb = $('sidebar');
      if (sb) sb.classList.toggle('open');
    });
  }

  // Close sidebar when clicking outside on mobile
  const mainArea = $('main');
  if (mainArea) {
    mainArea.addEventListener('click', () => {
      const sb = $('sidebar');
      if (sb && sb.classList.contains('open') && window.innerWidth <= 768) {
        sb.classList.remove('open');
      }
    });
  }

  // Nav click handlers
  document.querySelectorAll('#main-nav .nav-item').forEach(item=>{
    item.addEventListener('click',()=>setNav(item));
  });

  // Logout listener
  const logoutBtn = $('logout-btn');
  if(logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      logoutBtn.style.opacity = '0.5';
      logoutBtn.style.pointerEvents = 'none';
      await supabaseClient.auth.signOut();
      window.location.reload();
    });
  }

  // Setup key enter
  const ski2=$('setup-key-inp');
  if(ski2) ski2.addEventListener('keydown',e=>{if(e.key==='Enter')activate();});

  // Scroll button
  const msgs=$('messages');
  if(msgs) msgs.addEventListener('scroll',()=>{
    const sb=$('scroll-btn');
    if(sb) sb.style.display=(msgs.scrollHeight-msgs.scrollTop-msgs.clientHeight>80)?'flex':'none';
  });

  // Keyboard shortcuts
  document.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&e.key==='f'){
      const vc=$('view-chat');
      if(vc&&vc.style.display!=='none'){e.preventDefault();toggleChatSearch();}
    }
    if((e.ctrlKey||e.metaKey)&&e.key==='k'){
      e.preventDefault(); toggleCP();
    }
    if(e.key==='Escape'){ closeTmpl(); hideCP(); }
  });

  // Close sidebar on nav click (mobile)
  document.addEventListener('click', e=>{
    if(window.innerWidth > 768) return;
    const s=$('sidebar');
    if(s && s.classList.contains('open') && !s.contains(e.target) && !$('sidebar-toggle').contains(e.target)){
      s.classList.remove('open');
    }
  });

  // Clock & gauges
  updateClock(); setInterval(updateClock,1000);
  setInterval(driftGauges,2500);

  // WebSocket
  // tryWS(); // Deferred until login

  // Plugins
  initWorldClock();

  // Terminal
  termLog('sys','JARVIS Terminal ready. Type "help" for commands.');
});

/* ══════════════════════════════════════════════════
   COMMAND PALETTE
══════════════════════════════════════════════════ */
function toggleCP(){
  const cp=$('cmd-palette');if(!cp)return;
  const isShow = cp.style.display==='flex';
  if(isShow) hideCP(); else showCP();
}
function showCP(){
  const cp=$('cmd-palette'),inp=$('cp-inp');
  if(!cp||!inp)return;
  cp.style.display='flex';
  inp.value=''; filterCP();
  setTimeout(()=>inp.focus(),50);
}
function hideCP(){const cp=$('cmd-palette');if(cp)cp.style.display='none';}
function filterCP(){
  const q=$('cp-inp').value.toLowerCase();
  cpVisible=CP_COMMANDS.filter(c=>!q||c.title.toLowerCase().includes(q)||c.hint.toLowerCase().includes(q));
  cpActiveIdx=0; renderCP();
}
function renderCP(){
  const list=$('cp-list');if(!list)return;
  list.innerHTML='';
  cpVisible.forEach((c,i)=>{
    const item=document.createElement('div');
    item.className='cp-item'+(i===cpActiveIdx?' active':'');
    item.innerHTML=`<div class="cp-item-l"><span>${c.icon}</span><span>${c.title}</span></div><div class="cp-item-r">${c.hint}</div>`;
    item.onclick=()=>runCP(c);
    list.appendChild(item);
  });
}
function cpKey(e){
  if(e.key==='ArrowDown'){e.preventDefault();cpActiveIdx=(cpActiveIdx+1)%cpVisible.length;renderCP();document.querySelector('.cp-item.active')?.scrollIntoView({block:'nearest'});}
  if(e.key==='ArrowUp'){e.preventDefault();cpActiveIdx=(cpActiveIdx-1+cpVisible.length)%cpVisible.length;renderCP();document.querySelector('.cp-item.active')?.scrollIntoView({block:'nearest'});}
  if(e.key==='Enter'){e.preventDefault();if(cpVisible[cpActiveIdx])runCP(cpVisible[cpActiveIdx]);}
  if(e.key==='Escape'){hideCP();}
}
function runCP(c){c.run();hideCP();}

function toggleSidebar(){
  const s=$('sidebar');if(s)s.classList.toggle('open');
}

/* ══════════════════════════════════════════════════
   CLOCK
══════════════════════════════════════════════════ */
function updateClock(){
  const n=new Date(),p=v=>String(v).padStart(2,'0');
  const clk=$('clk'); if(clk) clk.textContent=`${p(n.getHours())}:${p(n.getMinutes())}:${p(n.getSeconds())}`;
  const D=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const M=['January','February','March','April','May','June','July','August','September','October','November','December'];
  const cd=$('clk-d'); if(cd) cd.textContent=`${D[n.getDay()]}, ${M[n.getMonth()]} ${n.getDate()}, ${n.getFullYear()}`;
  const gt=$('g-title'); if(gt){const h=n.getHours();gt.textContent=(h<12?'Good morning':h<17?'Good afternoon':'Good evening')+', Sir.';}
}
function driftGauges(){
  if(wsConnected)return;
  ['cpu','ram','disk','bat'].forEach(k=>{
    gauges[k]=Math.max(5,Math.min(95,gauges[k]+Math.floor(Math.random()*7)-3));
    const b=$('b-'+k); if(b) b.style.width=gauges[k]+'%';
    const v=$('bv-'+k); if(v) v.textContent=gauges[k]+'%';
  });
}

/* ══════════════════════════════════════════════════
   ACTIVATE / SETTINGS
══════════════════════════════════════════════════ */
async function activate(){
  const k=($('setup-key-inp').value||'').trim();
  if(!k){alert('Please enter your API key.');return;}
  const m=$('setup-model-sel').value;
  API_KEY=k; MODEL_ID=m;
  lss('j_key',k); lss('j_model',m);
  const ov=$('setup-overlay'); if(ov) ov.style.display='none';
  const ski=$('settings-key-inp'); if(ski) ski.value=k;
  syncModelSelects(m); updateModelBadge();
  await loadSessionsFromSupabase();
  if(!currentId) await spawnChat();
  setTimeout(sfxBoot,200);
}
function saveApiKey(){
  const k=($('settings-key-inp').value||'').trim();
  if(!k)return; API_KEY=k; lss('j_key',k); showToast('API Key Saved ✓');
}
function saveSettings(){
  const sp=$('sys-prompt-inp'); if(sp) lss('j_sysprompt',sp.value);
  const st=$('search-tog'); if(st){searchEnabled=st.checked; lss('j_search',searchEnabled);}
  updateSearchBadge();
  const sm=$('settings-model-sel'); if(sm) changeModel(sm.value);
}
function changeModel(v){
  if(!v)return;
  MODEL_ID=v; lss('j_model',v);
  syncModelSelects(v); updateModelBadge();
}
function changePersonality(v){
  personality=v; lss('j_pers',v);
  showToast('Personality: '+PERSONALITIES[v].split('—')[0].split('You are ')[1].trim());
  // Update system prompt based on personality
  const spi=$('sys-prompt-inp');
  if(spi) spi.value=PERSONALITIES[v];
  saveSettings();
}
function changeReasoning(v){
  reasoning=v; lss('j_reason',v);
  showToast('Reasoning: '+v.charAt(0).toUpperCase()+v.slice(1));
}
function changeWorkspace(v){
  workspace=v; lss('j_ws',v);
  showToast('Workspace: '+v.charAt(0).toUpperCase()+v.slice(1));
  renderHistory(($('hist-search')||{}).value||'');
}
function toggleAgent(){
  agentEnabled = $('agent-tog').checked;
  lss('j_agent', agentEnabled);
  showToast(agentEnabled ? 'Agent Mode: Enabled' : 'Agent Mode: Disabled');
}
async function optimizePrompt(){
  const mi=$('msg-inp');
  if(!mi || !mi.value.trim()){showToast('Enter a prompt to optimize');return;}
  showToast('Optimizing prompt...');
  const prompt = mi.value;
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${API_KEY}`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        contents: [{role:'user', parts:[{text: `Optimize the following prompt for an AI assistant. Make it more precise, structured, and effective. Respond ONLY with the optimized prompt text.\n\nPrompt: ${prompt}`}]}],
        generationConfig: {maxOutputTokens: 1024, temperature: 0.7}
      })
    });
    const data = await res.json();
    const optimized = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if(optimized){
      mi.value = optimized.trim();
      autoResize(mi);
      showToast('Prompt optimized ✓');
    }
  } catch (e) {
    console.error(e);
    showToast('Optimization failed');
  }
}
async function summarizeConversation(){
  const s=sessions[currentId];
  if(!s || s.messages.length < 3) return;
  showToast('Summarizing conversation...');
  try {
    const historyText = s.messages.map(m => `${m.role.toUpperCase()}: ${m.text}`).join('\n\n');
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${API_KEY}`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        contents: [{role:'user', parts:[{text: `Summarize the following conversation concisely, highlighting key points and any decisions made. Use markdown bullet points.\n\n${historyText}`}]}],
        generationConfig: {maxOutputTokens: 500, temperature: 0.5}
      })
    });
    const data = await res.json();
    const summary = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if(summary){
      const sumId = gid();
      s.messages.push({id: sumId, role: 'ai', text: '### Conversation Summary\n' + summary, time: tme(), isSummary: true});
      appendBubble('ai', '### Conversation Summary\n' + summary, tme(), false, sumId);
      persist();
      showToast('Summary generated ✓');
    }
  } catch (e) {
    console.error(e);
    showToast('Summarization failed');
  }
}
function populateModelSelects(){
  ['setup-model-sel','settings-model-sel','inline-model-sel','input-model-sel','pane-a-sel','pane-b-sel'].forEach((id,i)=>{
    const el=$(id); if(!el)return;
    el.innerHTML='';
    MODEL_IDS.forEach(m=>{
      const o=document.createElement('option');
      o.value=m; o.textContent=MODELS[m]; el.appendChild(o);
    });
    if(id==='pane-b-sel') el.value='gemini-2.5-flash';
  });
}
function syncModelSelects(v){
  ['setup-model-sel','settings-model-sel','inline-model-sel','input-model-sel'].forEach(id=>{
    const el=$(id); if(!el)return;
    [...el.options].forEach(o=>o.selected=(o.value===v));
  });
}
function updateModelBadge(){
  const mb=$('model-badge'); if(mb) mb.textContent=MODELS[MODEL_ID]||MODEL_ID;
}
function toggleSearch(){
  searchEnabled=!searchEnabled; lss('j_search',searchEnabled);
  updateSearchBadge(); showToast(searchEnabled?'Search On':'Search Off');
}
function updateSearchBadge(){
  const sb=$('search-badge'),st=$('search-txt'),tog=$('search-tog');
  if(sb) sb.classList.toggle('on',searchEnabled);
  if(st) st.textContent=searchEnabled?'Search On':'Search Off';
  if(tog) tog.checked=searchEnabled;
}

/* ══════════════════════════════════════════════════
   THEME
══════════════════════════════════════════════════ */
function applyTheme(name){
  document.body.className='theme-'+name;
  lss('j_theme',name);
  document.querySelectorAll('.theme-dot').forEach(d=>{
    d.classList.toggle('active',(d.getAttribute('onclick')||'').includes(name));
  });
}
function setTheme(name){applyTheme(name);showToast('Theme: '+name.charAt(0).toUpperCase()+name.slice(1));}

/* ══════════════════════════════════════════════════
   AVATAR
══════════════════════════════════════════════════ */
function uploadAvatar(inp){
  const f=inp.files[0]; if(!f)return;
  const r=new FileReader();
  r.onload=e=>{
    avatarURL=e.target.result;
    lss('j_avatar',avatarURL);
    syncAvatarPreview();
    showToast('Avatar updated ✓');
    renderMessages();
  };
  r.readAsDataURL(f);
}
function clearAvatar(){
  avatarURL=null;
  localStorage.removeItem('j_avatar');
  syncAvatarPreview();
  showToast('Avatar reset');
  renderMessages();
}
function syncAvatarPreview(){
  const p=$('avatar-prev-img');
  if(!p)return;
  if(avatarURL){p.src=avatarURL;p.style.display='block';}
  else p.style.display='none';
  // also update topbar avatar
  const ta=$('top-avatar');
  if(ta){
    if(avatarURL){ta.innerHTML=`<img src="${avatarURL}" style="width:100%;height:100%;object-fit:cover;border-radius:50%;"/>`;} 
    else ta.textContent='🤖';
  }
}
function makeUserAv(){
  const av=document.createElement('div');
  av.className='msg-av';
  if(avatarURL){
    const img=document.createElement('img');
    img.src=avatarURL; av.appendChild(img);
  } else {
    av.textContent='U';
  }
  return av;
}

/* ══════════════════════════════════════════════════
   NOTIFICATIONS
══════════════════════════════════════════════════ */
function requestNotif(){
  if(!('Notification' in window)){showToast('Not supported in this browser');return;}
  Notification.requestPermission().then(p=>{
    lss('j_notif',p);
    const ns=$('notif-status'); if(ns) ns.textContent=p==='granted'?'✓ Enabled':'✗ Denied';
    showToast(p==='granted'?'Notifications enabled ✓':'Permission denied');
  });
}
function sendNotif(text){
  if(!('Notification' in window)||Notification.permission!=='granted'||document.hasFocus())return;
  const n=new Notification('JARVIS AI',{body:text.slice(0,100)});
  n.onclick=()=>{window.focus();n.close();};
  const orig=document.title;
  document.title='🤖 JARVIS replied!';
  setTimeout(()=>document.title=orig,3000);
}

/* ══════════════════════════════════════════════════
   NAV
══════════════════════════════════════════════════ */
function setNav(el){
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.remove('active'));
  el.classList.add('active');
  const v=el.dataset.view;
  ['chat','files','security','network','split','plugins','settings'].forEach(name=>{
    const ve=$('view-'+name); if(!ve)return;
    ve.style.display=name===v?(name==='chat'||name==='split'?'flex':'block'):'none';
  });
  if(v==='files'){ renderFilesPanel(); initMonaco(); refreshTree(); }
  if(v==='settings') updateUsageUI();
  const gh=$('g-hint');
  if(gh) gh.textContent=v==='chat'?(currentId&&sessions[currentId]?.title&&sessions[currentId].title!=='New Chat'?sessions[currentId].title:'How can I assist you today?'):v.charAt(0).toUpperCase()+v.slice(1);
}

/* ══════════════════════════════════════════════════
   SESSIONS
══════════════════════════════════════════════════ */
async function persist(){
  if(!current_user_id || !currentId || !sessions[currentId]) return;
  const s = sessions[currentId];
  await supabaseClient.from('chat_sessions').update({ messages: s.messages, title: s.title }).eq('id', currentId);
  lss('j_cur',currentId||'');
}
async function loadLastActiveSession(userId) {
  if (!userId) return;
  
  // 2. Database Query Logic: limit 1 for most recent conversation
  const { data } = await supabaseClient.from('chat_sessions')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1);

  if (data && data.length > 0) {
    const s = data[0];
    s.apiHistory = s.apiHistory || [];
    s.messages = s.messages || [];
    sessions[s.id] = s;
    currentId = s.id;
    lss('j_cur', currentId);
    
    // 3. UI Restoration: explicitly iterate and render messages
    const mc = document.getElementById('messages');
    if (mc) {
      mc.innerHTML = '';
      s.messages.forEach(msg => {
        // Pass each message into the existing chat UI rendering function (differentiates user/ai internally)
        appendBubble(msg.role, msg.text, msg.time, false, msg.id, msg.grounding, msg.imgURL);
      });
      // Automatically scroll to bottom
      mc.scrollTop = mc.scrollHeight;
    }
    
    renderHistory();
    
    // Background fetch to populate the rest of the history sidebar
    supabaseClient.from('chat_sessions').select('id,title,pinned,created_at').eq('user_id', userId).order('created_at', { ascending: false }).then(({data: hist}) => {
      if(hist){
        hist.forEach(h => { if(!sessions[h.id]) sessions[h.id] = { ...h, messages: [], apiHistory: [] }; });
        renderHistory();
      }
    });
  } else {
    spawnChat();
  }
}

async function loadSessionsFromSupabase(){
  if(!current_user_id) return;
  let { data } = await supabaseClient.from('chat_sessions').select('*').eq('user_id', current_user_id).order('created_at', { ascending: false });
  sessions = {};
  if(data && data.length > 0) {
    data.forEach(s => {
      s.apiHistory = s.apiHistory || [];
      s.messages = s.messages || [];
      sessions[s.id] = s;
    });
    const c=lsg('j_cur');
    currentId = (c && sessions[c]) ? c : data[0].id;
  }
  if(Object.keys(sessions).length > 0) {
    // If the active session has no messages, inject a greeting so the panel isn't blank
    if(currentId && sessions[currentId] && sessions[currentId].messages.length === 0) {
      sessions[currentId].messages.push({id:gid(),role:'ai',text:'All systems operational. How can I assist you today?',time:tme()});
      persist(); // save the greeting to cloud
    }
    renderMessages(); 
    renderHistory();
  }
}
async function spawnChat(){
  if(!current_user_id) return;
  const initialMessage = [{id:gid(),role:'ai',text:'All systems operational. How can I assist you today?',time:tme()}];
  const { data, error } = await supabaseClient.from('chat_sessions').insert([{ user_id: current_user_id, title: 'New Chat', messages: initialMessage }]).select();
  if(data && data.length > 0) {
    const s = data[0];
    s.apiHistory = [];
    s.workspace = workspace;
    sessions[s.id] = s;
    currentId = s.id;
    pendingFiles=[];
    const ap=$('attach-prev'); if(ap) ap.innerHTML='';
    persist();
    renderMessages();
    renderHistory();
    const gh=$('g-hint'); if(gh) gh.textContent='How can I assist you today?';
  } else if (error) {
    showToast('Error creating chat: ' + error.message);
  }
}
function clearHistory(){
  if(confirm('Clear all conversation history? This cannot be undone.')){
    sessions={}; persist(); spawnChat(); showToast('History cleared');
  }
}
function newChat(){spawnChat();}
function loadChat(id){
  updateJarvisStatus('Restoring chat memory...', 'working-slow');
  currentId=id; pendingFiles=[];
  const ap=$('attach-prev'); if(ap) ap.innerHTML='';
  renderMessages(); renderHistory();
  const gh=$('g-hint'); if(gh) gh.textContent=sessions[id]?.title||'How can I assist you today?';
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.remove('active'));
  const chatNav=document.querySelector('[data-view="chat"]'); if(chatNav) chatNav.classList.add('active');
  ['files','security','network','split','plugins','settings'].forEach(n=>{const e=$('view-'+n);if(e)e.style.display='none';});
  const vc=$('view-chat'); if(vc) vc.style.display='flex';
  persist();
  setTimeout(() => updateJarvisStatus('JARVIS AI', 'idle'), 400);
}
function deleteChat(id,e){
  e.stopPropagation();
  delete sessions[id];
  if(current_user_id && supabaseClient){
    supabaseClient.from('chat_sessions').delete().eq('id', id).then();
  }
  if(currentId===id){
    const ids=Object.keys(sessions);
    if(ids.length) loadChat(ids[ids.length-1]);
    else spawnChat();
  } else {renderHistory(); persist();}
}
function togglePin(id,e){
  e.stopPropagation();
  sessions[id].pinned=!sessions[id].pinned;
  persist(); renderHistory(($('hist-search')||{}).value||'');
  showToast(sessions[id].pinned?'📌 Pinned':'Unpinned');
}
function startRename(id,el){
  const s=sessions[id];
  const inp=document.createElement('input');
  inp.className='hist-rename'; inp.value=s.title;
  el.replaceWith(inp); inp.focus(); inp.select();
  const done=()=>{
    s.title=inp.value.trim()||s.title;
    persist(); renderHistory(($('hist-search')||{}).value||'');
    if(id===currentId){const gh=$('g-hint');if(gh)gh.textContent=s.title;}
  };
  inp.onblur=done;
  inp.onkeydown=e=>{if(e.key==='Enter')inp.blur();if(e.key==='Escape'){inp.value=s.title;inp.blur();}};
}

/* ══════════════════════════════════════════════════
   HISTORY
══════════════════════════════════════════════════ */
function renderHistory(filter=''){
  const el=$('history-list'); if(!el)return;
  el.innerHTML='';
  const q=(filter||'').toLowerCase();
  const ids=Object.keys(sessions).reverse();
  const pinned=ids.filter(id=>sessions[id].pinned);
  const rest=ids.filter(id=>!sessions[id].pinned);
  const visible=[...pinned,...rest].filter(id=>{
    const s=sessions[id];
    if(s.workspace && s.workspace !== workspace) return false;
    if(!q)return true;
    return s.title.toLowerCase().includes(q)||s.messages.some(m=>m.text.toLowerCase().includes(q));
  });
  if(!visible.length){el.innerHTML=`<div style="font-size:11px;color:#2a4a5a;padding:6px 16px;">${q?'No matches':'No history yet'}</div>`;return;}
  visible.forEach(id=>{
    const s=sessions[id];
    const div=document.createElement('div');
    div.className='hist-item'+(id===currentId?' current':'')+(s.pinned?' pinned':'');
    let titleHtml=esc(s.title);
    if(q){const re=new RegExp(`(${esc(q)})`, 'gi');titleHtml=titleHtml.replace(re,'<mark style="background:#00e5c830;color:var(--ac);border-radius:2px;">$1</mark>');}
    div.innerHTML=`<svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" style="flex-shrink:0;opacity:.6"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><span class="hi-txt" ondblclick="startRename('${id}',this)">${titleHtml}</span><span class="hist-pin${s.pinned?' on':''}" onclick="togglePin('${id}',event)">📌</span><span class="hi-del" onclick="deleteChat('${id}',event)">✕</span>`;
    div.onclick=e=>{if(!['hi-del','hist-pin'].some(c=>e.target.classList.contains(c)))loadChat(id);};
    el.appendChild(div);
  });
}

/* ══════════════════════════════════════════════════
   MESSAGES
══════════════════════════════════════════════════ */
function renderMessages(){
  const el=$('messages'); if(!el)return;
  el.innerHTML='';
  const s=sessions[currentId]; if(!s)return;
  s.messages.forEach(m=>appendBubble(m.role,m.text,m.time,false,m.id,m.grounding,m.imgURL));
  el.scrollTop=el.scrollHeight;
}

async function addUserMsg(text,imgURL){
  const t=tme(),id=gid();
  appendBubble('user',text,t,false,id,null,imgURL);
  
  if(currentId&&sessions[currentId]){
    sessions[currentId].messages.push({id,role:'user',text,time:t,imgURL:imgURL||null});
    // ── Dynamic title on first real message ──────────────────────────
    if(sessions[currentId].title==='New Chat'){
      const clean=text.replace(/📎[^\n]*/g,'').trim();
      const newTitle=(clean||'Attached file').slice(0,25)+(clean.length>25?'...':'');
      sessions[currentId].title=newTitle;
      // Push to Supabase immediately
      if(current_user_id && supabaseClient){
        await supabaseClient
          .from('chat_sessions')
          .update({ title: newTitle })
          .eq('id', currentId)
          .eq('user_id', current_user_id);
      }
      // Refresh header hint and sidebar list right away
      const gh=$('g-hint');if(gh)gh.textContent=newTitle;
      renderHistory(($('hist-search')||{}).value||'');
    }
    persist();
  }
}

function appendBubble(role,text,time,animate,msgId,grounding,imgURL){
  const el=$('messages'); if(!el)return;
  const row=document.createElement('div');
  row.className='msg-row '+(role==='user'?'user':'ai');
  row.dataset.msgId=msgId||'';

  const body=document.createElement('div');
  body.className='msg-body';

  // Sender Name & Avatar Info (Compact)
  if(role==='ai'){
    const sn=document.createElement('div');
    sn.className='msg-sender';
    sn.innerHTML='<span class="ai-core-dot"></span><span>JARVIS AI</span>';
    body.appendChild(sn);
  }

  // Hover actions
  const acts=document.createElement('div');
  acts.className='msg-actions';
  const cpB=`<button class="act-btn" onclick="copyMsg(this)" title="Copy"><svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>`;
  const dlB=`<button class="act-btn" onclick="deleteMsg(this)" title="Delete"><svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg></button>`;
  const rgB=`<button class="act-btn" onclick="regenMsg(this)" title="Regenerate"><svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-3.5"/></svg></button>`;
  acts.innerHTML=role==='ai'?cpB+rgB+dlB:cpB+dlB;
  body.appendChild(acts);

  const bub=document.createElement('div');
  bub.className='bubble '+role;
  
  if(imgURL){
    const img=document.createElement('img');
    img.src=imgURL; img.className='img-prev-bubble'; img.alt='Image';
    bub.appendChild(img);
  }

  if(animate){
    streamBubble=bub;
    streamCursor=document.createElement('span');
    streamCursor.className='tw-cursor';
    bub.appendChild(streamCursor);
  } else {
    const d=document.createElement('div');
    d.innerHTML=fmtText(text);
    bub.appendChild(d);
    if(grounding) bub.appendChild(mkGrounding(grounding));
    setTimeout(()=>{
      bub.querySelectorAll('pre code').forEach(b=>{try{Prism.highlightElement(b);}catch{}});
      if(typeof mermaid!=='undefined'){ bub.querySelectorAll('.mermaid').forEach(b=>{try{mermaid.init(undefined,b);}catch{}}); }
      renderCharts(bub);
      if(role==='ai') addCanvasBtns(bub);
    },50);
    
    // Collapsible logic
    setTimeout(()=>{
      if(bub.scrollHeight>250 && !bub.dataset.coll){
        bub.dataset.coll='1';
        const inner=document.createElement('div'); inner.className='bubble-inner';
        while(bub.firstChild) inner.appendChild(bub.firstChild);
        bub.classList.add('bubble-collapsible'); bub.appendChild(inner);
        const cb=document.createElement('button'); cb.className='collapse-btn'; cb.textContent='▼ Show full response';
        cb.onclick=()=>{
          bub.classList.toggle('bubble-collapsible');
          cb.textContent=bub.classList.contains('bubble-collapsible')?'▼ Show full response':'▲ Collapse';
        };
        bub.appendChild(cb);
      }
    },100);
  }

  body.appendChild(bub);

  // Ratings for AI
  if(role==='ai' && msgId){
    const rr=document.createElement('div');
    rr.className='rating-row';
    const cr=ratings[msgId]||null;
    rr.innerHTML=`<button class="rate-btn${cr==='up'?' liked':''}" onclick="rateMsg('${msgId}','up',this)" title="Helpful">👍</button><button class="rate-btn${cr==='down'?' disliked':''}" onclick="rateMsg('${msgId}','down',this)" title="Unhelpful">👎</button><button class="branch-btn" onclick="branchFrom('${msgId}')">Branch</button>`;
    body.appendChild(rr);
  }

  // Message Time
  const tDiv=document.createElement('div');
  tDiv.className='msg-time';
  tDiv.textContent=time||tme();
  body.appendChild(tDiv);

  row.appendChild(body);
  el.appendChild(row);
  el.scrollTop=el.scrollHeight;
}

/* ══════════════════════════════════════════════════
   MSG ACTIONS
══════════════════════════════════════════════════ */
function copyMsg(btn){const b=btn.closest('.msg-body').querySelector('.bubble');navigator.clipboard.writeText(b.innerText||b.textContent).then(()=>showToast('Copied ✓'));}
function deleteMsg(btn){
  const row=btn.closest('.msg-row'),mid=row.dataset.msgId;
  if(currentId&&mid){sessions[currentId].messages=sessions[currentId].messages.filter(m=>m.id!==mid);persist();}
  row.remove();
}
function regenMsg(btn){
  if(isStreaming)return;
  const s=sessions[currentId];if(!s)return;
  const msgs=s.messages;let li=-1;
  for(let i=msgs.length-1;i>=0;i--){if(msgs[i].role==='user'){li=i;break;}}
  if(li===-1)return;
  const removed=msgs.splice(li+1);
  removed.forEach(m=>{const r=document.querySelector(`.msg-row[data-msg-id="${m.id}"]`);if(r)r.remove();});
  s.apiHistory=s.apiHistory.slice(0,li+1);persist();
  callGemini([...s.apiHistory,{role:'user',parts:[{text:msgs[li].text}]}],s);
}
function rateMsg(id,val,btn){
  ratings[id]=val;lss('j_ratings',JSON.stringify(ratings));
  btn.closest('.rating-row').querySelectorAll('.rate-btn').forEach(b=>b.classList.remove('liked','disliked'));
  btn.classList.add(val==='up'?'liked':'disliked');
  showToast(val==='up'?'👍 Helpful':'👎 Unhelpful');
}
function branchFrom(msgId){
  const s=sessions[currentId];if(!s)return;
  const idx=s.messages.findIndex(m=>m.id===msgId);if(idx===-1)return;
  const id=gid();
  sessions[id]={id,title:'Branch: '+s.title.slice(0,20),messages:[...s.messages.slice(0,idx+1).map(m=>({...m,id:gid()}))],apiHistory:[...s.apiHistory.slice(0,Math.ceil(idx/2))]};
  persist();loadChat(id);showToast('🌿 Branch created');
}
function showToast(msg){const t=$('toast');if(!t)return;t.textContent=msg;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),1800);}
function scrollBot(){const el=$('messages');if(el)el.scrollTop=el.scrollHeight;const sb=$('scroll-btn');if(sb)sb.style.display='none';}

/* ══════════════════════════════════════════════════
   FORMAT TEXT
══════════════════════════════════════════════════ */
function fmtText(raw) {
  const codes = [];
  // 1. Extract and preserve code blocks
  let t = raw.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const placeholder = `__CODE_BLOCK_${codes.length}__`;
    if (lang.toLowerCase() === 'mermaid') {
      codes.push(`<div class="mermaid">${esc(code.trim())}</div>`);
    } else if (lang.toLowerCase() === 'chart') {
      const chartId = 'chart-' + Math.random().toString(36).slice(2);
      codes.push(`<div class="chart-wrap"><canvas id="${chartId}" data-chartdef="${encodeURIComponent(code.trim())}"></canvas></div>`);
    } else {
      codes.push(`<pre><code class="language-${lang || 'none'}">${esc(code.trim())}</code></pre>`);
    }
    return placeholder;
  });

  // 2. Escape the rest of the text
  t = esc(t);

  // 3. Markdown replacements
  t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
  t = t.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/\*(.*?)\*/g, '<em>$1</em>');
  t = t.replace(/^### (.+)$/gm, '<strong style="color:var(--ac);font-size:13px;display:block;margin:4px 0">$1</strong>');
  t = t.replace(/^## (.+)$/gm, '<strong style="color:var(--ac);font-size:14px;display:block;margin:5px 0">$1</strong>');
  t = t.replace(/^# (.+)$/gm, '<strong style="color:var(--ac);font-size:15px;display:block;margin:6px 0">$1</strong>');
  
  t = t.replace(/^\|(.+)\|\s*\n\|[-| :]+\|\s*\n((?:\|.+\|\s*\n?)*)/gm, (_, hdr, body) => {
    const ths = hdr.split('|').map(c => c.trim()).filter(Boolean).map(c => `<th>${c}</th>`).join('');
    const rows = body.trim().split('\n').map(r => `<tr>${r.split('|').map(c => c.trim()).filter(Boolean).map(c => `<td>${c}</td>`).join('')}</tr>`).join('');
    return `<table><thead><tr>${ths}</tr></thead><tbody>${rows}</tbody></table>`;
  });

  t = t.replace(/^\s*[-*] (.+)$/gm, '<li>$1</li>');
  t = t.replace(/(<li>[\s\S]*?<\/li>)/g, '<ul>$1</ul>');

  // 4. Line breaks for non-code text
  t = t.replace(/\n\n+/g, '</p><p>').replace(/\n/g, '<br/>');

  // 5. Restore code blocks
  codes.forEach((html, i) => {
    t = t.replace(`__CODE_BLOCK_${i}__`, html);
  });

  return `<p>${t}</p>`;
}
function mkGrounding(g){
  const box=document.createElement('div');box.className='grounding-box';
  box.innerHTML='<strong style="font-size:10px;letter-spacing:1px;">⚡ GROUNDING SOURCES</strong><br/>';
  if(g.webSearchQueries?.length)box.innerHTML+=`Queries: ${g.webSearchQueries.map(q=>`<em>${esc(q)}</em>`).join(', ')}<br/>`;
  if(g.groundingChunks?.length)g.groundingChunks.forEach(c=>{if(c.web)box.innerHTML+=`<a href="${c.web.uri}" target="_blank">🔗 ${esc(c.web.title||c.web.uri)}</a><br/>`;});
  return box;
}

/* ══════════════════════════════════════════════════
   IN-CHAT SEARCH
══════════════════════════════════════════════════ */
function toggleChatSearch(){const b=$('chat-search-bar');if(!b)return;const o=b.classList.toggle('open');if(o){const i=$('cs-inp');if(i)i.focus();}else{clearCS();const i=$('cs-inp');if(i)i.value='';}}
function csKey(e){if(e.key==='Escape')toggleChatSearch();if(e.key==='Enter')stepSearch(e.shiftKey?-1:1);}
function runChatSearch(q){
  clearCS();csMatches=[];csIdx=0;
  const cnt=$('cs-count');if(!q.trim()){if(cnt)cnt.textContent='0/0';return;}
  const msgs=$('messages');if(!msgs)return;
  msgs.querySelectorAll('.bubble').forEach(bub=>{
    const walker=document.createTreeWalker(bub,NodeFilter.SHOW_TEXT);
    const nodes=[];let n;while(n=walker.nextNode())nodes.push(n);
    nodes.forEach(node=>{
      const idx=node.textContent.toLowerCase().indexOf(q.toLowerCase());
      if(idx===-1)return;
      const span=document.createElement('mark');span.className='sh-mark';
      const after=node.splitText(idx);after.splitText(q.length);
      span.appendChild(after.cloneNode(true));after.parentNode.replaceChild(span,after);
      csMatches.push(span);
    });
  });
  updateCSCount();if(csMatches.length)scrollToMatch(0);
}
function clearCS(){const msgs=$('messages');if(msgs)msgs.querySelectorAll('.sh-mark').forEach(m=>{m.parentNode.replaceChild(document.createTextNode(m.textContent),m);});}
function stepSearch(dir){if(!csMatches.length)return;csMatches[csIdx]?.classList.remove('cur');csIdx=(csIdx+dir+csMatches.length)%csMatches.length;scrollToMatch(csIdx);updateCSCount();}
function scrollToMatch(i){csMatches[i]?.classList.add('cur');csMatches[i]?.scrollIntoView({block:'center',behavior:'smooth'});}
function updateCSCount(){const c=$('cs-count');if(c)c.textContent=`${csMatches.length?csIdx+1:0}/${csMatches.length}`;}

/* ══════════════════════════════════════════════════
   CHAR COUNTER
══════════════════════════════════════════════════ */
function updateCharBar(el){
  const len=el.value.length,est=Math.ceil(len/4),cb=$('char-bar');
  if(!cb)return;
  if(!len){cb.textContent='';cb.className='';return;}
  cb.textContent=`${len} chars · ~${est} tokens`;
  cb.className=est>1500?'danger':est>800?'warn':'';
}

/* ══════════════════════════════════════════════════
   EXPORT
══════════════════════════════════════════════════ */
function exportChat(fmt){
  const s=sessions[currentId];if(!s)return;
  const title=s.title||'JARVIS Chat';
  const content=fmt==='md'
    ?`# ${title}\n_Exported ${new Date().toLocaleString()}_\n\n---\n\n`+s.messages.map(m=>`**${m.role==='user'?'User':'JARVIS AI'}** _(${m.time})_\n\n${m.text}\n\n---\n\n`).join('')
    :`JARVIS AI — ${title}\nExported: ${new Date().toLocaleString()}\n${'='.repeat(50)}\n\n`+s.messages.map(m=>`[${m.time}] ${m.role==='user'?'User':'JARVIS AI'}:\n${m.text}\n\n${'-'.repeat(40)}\n\n`).join('');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([content],{type:'text/plain'}));a.download=`jarvis-${title.replace(/[^a-z0-9]/gi,'_').toLowerCase()}.${fmt}`;a.click();URL.revokeObjectURL(a.href);
  showToast(`Exported .${fmt.toUpperCase()}`);
}

/* ══════════════════════════════════════════════════
   TYPING INDICATOR
══════════════════════════════════════════════════ */
function addTyping(){
  const el=$('messages');if(!el)return;
  const row=document.createElement('div');
  row.className='msg-row ai';
  row.id='typing-row';
  row.innerHTML='<div class="msg-body"><div class="msg-sender"><span class="ai-core-dot"></span><span>JARVIS AI</span></div><div class="bubble ai"><div class="typing-dots"><span></span><span></span><span></span></div></div></div>';
  el.appendChild(row);
  el.scrollTop=el.scrollHeight;
}
function removeTyping(){const t=$('typing-row');if(t)t.remove();}
function showTB(){tokenCount=0;const tb=$('token-bar'),tc=$('token-count');if(tb)tb.style.display='flex';if(tc)tc.textContent='0';}
function hideTB(){const tb=$('token-bar');if(tb)tb.style.display='none';}
function incTok(n){tokenCount+=n;const tc=$('token-count');if(tc)tc.textContent=tokenCount;}

/* ══════════════════════════════════════════════════
   FILES
══════════════════════════════════════════════════ */
async function handleFiles(fl){
  for(const f of Array.from(fl)){
    let text=null,durl=null,b64=null;
    const isBinary = f.type.includes('pdf') || f.type.includes('word') || f.type.includes('excel') || f.type.includes('csv') || f.type.includes('sheet');
    
    if(f.type.startsWith('image/')){durl=await new Promise(r=>{const fr=new FileReader();fr.onload=()=>r(fr.result);fr.readAsDataURL(f);});}
    else if(isBinary){
        b64 = await new Promise(r=>{const fr=new FileReader();fr.onload=()=>r(fr.result.split(',')[1]);fr.readAsDataURL(f);});
    }
    else{try{text=await f.text();}catch{}}
    
    const obj={id:gid(),name:f.name,type:f.type,raw:f,text,size:f.size,durl,b64};
    pendingFiles.push(obj);allFiles.push(obj);
    
    if(wsConnected){
        if(b64){
            ws.send(JSON.stringify({type:'index_file', name:f.name, content:b64, is_b64:true}));
        } else if(text!==null){
            fileIndex[f.name]={content:text,sentOnTurn:null};
            fileCtxEnabled[obj.id]=true;
            ws.send(JSON.stringify({type:'index_file', name:f.name, content:text}));
        }
    }
  }
  $('file-inp').value='';renderAttachPrev();
}
function renderAttachPrev(){
  const el=$('attach-prev');if(!el)return;el.innerHTML='';
  pendingFiles.forEach((f,i)=>{
    const chip=document.createElement('div');chip.className='att-chip';
    chip.innerHTML=f.durl?`<img src="${f.durl}" alt="${esc(f.name)}"/><span style="max-width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(f.name)}</span><span class="rm" onclick="removePending(${i})">✕</span>`:`<span>${f.type.includes('pdf')?'📕':'📄'}</span><span style="max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(f.name)}</span><span class="rm" onclick="removePending(${i})">✕</span>`;
    el.appendChild(chip);
  });
}
function removePending(i){pendingFiles.splice(i,1);renderAttachPrev();}
function renderFilesPanel(){
  const grid=$('files-grid'),empty=$('files-empty'),ctxPanel=$('file-ctx-panel'),ctxList=$('file-ctx-list');
  if(!grid)return;grid.innerHTML='';
  const textFiles=allFiles.filter(f=>f.text!==null);
  if(ctxPanel) ctxPanel.style.display=textFiles.length?'block':'none';
  if(ctxList){
    ctxList.innerHTML='';
    textFiles.forEach(f=>{
      const row=document.createElement('div');row.className='fc-ctx-row';
      row.innerHTML=`<span class="fc-ctx-name">${esc(f.name)}</span><span class="fc-ctx-size">${(f.size/1024).toFixed(1)}KB</span><label class="tog-sw" style="transform:scale(.8);"><input type="checkbox" ${fileCtxEnabled[f.id]!==false?'checked':''} onchange="fileCtxEnabled['${f.id}']=this.checked"/><span class="tog-track"></span></label>`;
      ctxList.appendChild(row);
    });
  }
  if(!allFiles.length){if(empty)empty.style.display='block';return;}
  if(empty)empty.style.display='none';
  allFiles.forEach(f=>{
    const card=document.createElement('div');card.className='file-card';
    card.innerHTML=f.durl?`<img src="${f.durl}" class="file-img-prev" alt="${esc(f.name)}"/><div class="fc-name">${esc(f.name)}</div><div class="fc-size">${(f.size/1024).toFixed(1)} KB</div>`:`<div class="fc-icon">${f.type.includes('pdf')?'📕':'📄'}</div><div class="fc-name">${esc(f.name)}</div><div class="fc-size">${(f.size/1024).toFixed(1)} KB</div>`;
    grid.appendChild(card);
  });
}
function toB64(file){return new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result.split(',')[1]);r.onerror=rej;r.readAsDataURL(file);});}

/* ══════════════════════════════════════════════════
   TEMPLATES
══════════════════════════════════════════════════ */
function toggleTmpl(){const p=$('tmpl-panel');if(!p)return;p.style.display=p.style.display==='flex'?'none':'flex';if(p.style.display==='flex')renderTemplates();}
function closeTmpl(){const p=$('tmpl-panel');if(p)p.style.display='none';}
function renderTemplates(filter=''){
  const grid=$('tmpl-grid');if(!grid)return;grid.innerHTML='';
  const q=(filter||'').toLowerCase();
  const visible=templates.filter(t=>!q||t.title.toLowerCase().includes(q)||t.body.toLowerCase().includes(q));
  if(!visible.length){grid.innerHTML='<div style="color:#3a5a6a;font-size:12px;padding:8px;">No templates. Add one below!</div>';return;}
  visible.forEach(t=>{
    const card=document.createElement('div');card.className='tmpl-card';
    card.innerHTML=`<div class="tc-title">${esc(t.title)}</div><div class="tc-body">${esc(t.body)}</div><button class="tc-del" onclick="delTemplate('${t.id}',event)">✕</button>`;
    card.onclick=e=>{
      if(e.target.classList.contains('tc-del'))return;
      const mi=$('msg-inp');if(mi){mi.value=t.body;autoResize(mi);updateCharBar(mi);mi.focus();}
      closeTmpl();
    };
    grid.appendChild(card);
  });
}
function addTemplate(){
  const ti=$('tmpl-title-inp'),bi=$('tmpl-body-inp');
  if(!ti||!bi)return;
  const title=ti.value.trim(),body=bi.value.trim();
  if(!title||!body){showToast('Enter title and prompt');return;}
  templates.push({id:'t'+Date.now(),title,body});
  lss('j_templates',JSON.stringify(templates));
  renderTemplates();ti.value='';bi.value='';showToast('Template added ✓');
}
function delTemplate(id,e){e.stopPropagation();templates=templates.filter(t=>t.id!==id);lss('j_templates',JSON.stringify(templates));renderTemplates();}

/* ══════════════════════════════════════════════════
   USAGE
══════════════════════════════════════════════════ */
function trackUsage(tokens){
  const today=new Date().toDateString();
  if(usageData.lastDate!==today){usageData.dailyTokens=0;usageData.lastDate=today;}
  usageData.totalTokens+=tokens;usageData.dailyTokens+=tokens;
  lss('j_usage',JSON.stringify(usageData));updateUsageUI();
}
function updateUsageUI(){
  const allMsgs=Object.values(sessions).reduce((a,s)=>a+s.messages.length,0);
  const us=$('u-sessions'),um=$('u-messages'),ut=$('u-tokens'),udb=$('u-daily-bar'),udv=$('u-daily-val');
  if(us) us.textContent=Object.keys(sessions).length;
  if(um) um.textContent=allMsgs;
  const tk=usageData.totalTokens;
  if(ut) ut.textContent=tk>1000?`${(tk/1000).toFixed(1)}k`:tk;
  const pct=Math.min(100,(usageData.dailyTokens/50000)*100);
  if(udb) udb.style.width=pct+'%';
  if(udv) udv.textContent=`${usageData.dailyTokens.toLocaleString()} / 50k`;
}
function resetUsage(){usageData={totalTokens:0,dailyTokens:0,lastDate:''};lss('j_usage',JSON.stringify(usageData));updateUsageUI();showToast('Usage stats reset');}

/* ══════════════════════════════════════════════════
   NEURAL MEMORY
══════════════════════════════════════════════════ */
function renderMemoryUI(){
  const el=$('memory-list'); if(!el)return;
  el.innerHTML='';
  if(!neuralMemory.length){el.innerHTML='<div style="font-size:11px;color:#3a5a6a;">No neural memory stored.</div>';return;}
  neuralMemory.forEach(m=>{
    const row=document.createElement('div');row.className='fc-ctx-row';
    row.innerHTML=`<span class="fc-ctx-name"><strong>${esc(m.key)}:</strong> ${esc(m.value)}</span><button class="hi-del" style="display:block;" onclick="deleteMemory('${esc(m.key)}')">✕</button>`;
    el.appendChild(row);
  });
}
function addMemory(){
  const ki=$('mem-key-inp'),vi=$('mem-val-inp');
  const key=ki.value.trim(),val=vi.value.trim();
  if(!key||!val){showToast('Key and value required');return;}
  if(!wsConnected){showToast('Bridge not connected');return;}
  ws.send(JSON.stringify({type:'update_memory',key,value:val}));
  ki.value='';vi.value='';
  showToast('Fact stored in neural core ✓');
}
function deleteMemory(key){
  if(!wsConnected){showToast('Bridge not connected');return;}
  if(confirm(`Erase "${key}" from neural core?`)){
    ws.send(JSON.stringify({type:'delete_memory',key}));
    showToast('Fact erased');
  }
}

/* ══════════════════════════════════════════════════
   MEMORY COMPRESSION
══════════════════════════════════════════════════ */
async function maybeCompress(s){
  if(!s||s.apiHistory.length<20)return;
  const toSum=s.apiHistory.slice(0,-6),fresh=s.apiHistory.slice(-6);
  try{
    const res=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${API_KEY}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contents:[{role:'user',parts:[{text:`Summarize in 3-5 sentences:\n\n${toSum.map(t=>`${t.role}: ${JSON.stringify(t.parts)}`).join('\n')}`}]}],generationConfig:{maxOutputTokens:300}})});
    const data=await res.json();
    const summary=data.candidates?.[0]?.content?.parts?.[0]?.text||'[Previous conversation]';
    s.apiHistory=[{role:'user',parts:[{text:`[Summary]: ${summary}`}]},{role:'model',parts:[{text:'Understood.'}]},...fresh];
  }catch{}
}

/* ══════════════════════════════════════════════════
   AUTO TITLE
══════════════════════════════════════════════════ */
async function autoTitle(sid,userMsg,aiReply){
  if(!sessions[sid]||sessions[sid].title!=='New Chat')return;
  try{
    const res=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${API_KEY}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contents:[{role:'user',parts:[{text:`Generate a concise 3-4 word title for a chat starting with:\nUser: ${userMsg.slice(0,120)}\nAI: ${aiReply.slice(0,120)}\n\nRespond with ONLY the title, no quotes.`}]}],generationConfig:{maxOutputTokens:12,temperature:0.7}})});
    const data=await res.json();
    const title=data.candidates?.[0]?.content?.parts?.[0]?.text?.trim().replace(/['"]/g,'').slice(0,40);
    if(title&&sessions[sid]){sessions[sid].title=title;persist();renderHistory();if(sid===currentId){const gh=$('g-hint');if(gh)gh.textContent=title;}}
  }catch{}
}

/* ══════════════════════════════════════════════════
   SEND
══════════════════════════════════════════════════ */
function handleKey(e){if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();sendMsg();}}
function autoResize(el){el.style.height='auto';el.style.height=Math.min(el.scrollHeight,130)+'px';}

/* ══════════════════════════════════════════════════
   KNOWLEDGE BASE
══════════════════════════════════════════════════ */
function queryKB(txt){
  return new Promise((resolve)=>{
    if(!wsConnected){resolve([]);return;}
    const id = gid();
    const handler = (e)=>{
      const d = JSON.parse(e.data);
      if(d.type === 'query_kb_response' && d.id === id){
        ws.removeEventListener('message', handler);
        resolve(d.data || []);
      }
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({
      type: 'query_kb',
      query: txt,
      id,
      selected_model: getActiveModel(),
      custom_api_key: ($('user-api-key')?.value.trim()) || null,
    }));
    // Timeout
    setTimeout(()=>{ ws.removeEventListener('message', handler); resolve([]); }, 2000);
  });
}



async function sendMsg(){
  const inp=$('msg-inp');if(!inp)return;
  const txt=inp.value.trim();
  if((!txt&&!pendingFiles.length)||!API_KEY||isStreaming)return;
  inp.value='';inp.style.height='auto';updateCharBar(inp);
  sfxSend();

  const files=[...pendingFiles];pendingFiles=[];renderAttachPrev();
  if(files.length) updateJarvisStatus('Encoding file payload...', 'working-slow');
  const s=sessions[currentId];const turnIdx=s.apiHistory.length;
  let dispText=txt;
  if(files.length)dispText=files.map(f=>`📎 ${f.name}`).join('  ')+(txt?'\n'+txt:'');
  const firstImg=files.find(f=>f.durl)?.durl||null;
  addUserMsg(dispText,firstImg);
  
  if(s.title === 'New Chat' && s.messages.length <= 2){
    s.title = txt.slice(0, 25) + (txt.length > 25 ? '...' : '');
    if(current_user_id && supabaseClient){
      supabaseClient.from('chat_sessions').update({title: s.title})
        .eq('id', currentId).eq('user_id', current_user_id)
        .then(()=>renderHistory());
    } else {
      renderHistory();
    }
  }

  await maybeCompress(s);

  // FETCH KNOWLEDGE BASE CONTEXT (RAG)
  const kbContext = txt ? await queryKB(txt) : [];

  const parts=[];
  if(kbContext.length){
    let kbStr = "[KNOWLEDGE BASE CONTEXT]:\n";
    kbContext.forEach(res => kbStr += `From ${res.file}: ${res.text}\n`);
    parts.push({text: kbStr});
  }

  for(const fname of Object.keys(fileIndex)){
    const fi=fileIndex[fname];
    const fobj=allFiles.find(f=>f.name===fname);
    if(fobj&&fileCtxEnabled[fobj.id]===false)continue;
    if(fi.sentOnTurn===null||txt.toLowerCase().includes(fname.toLowerCase())){
      parts.push({text:`[File: ${fname}]\n\`\`\`\n${fi.content}\n\`\`\``});
      fi.sentOnTurn=turnIdx;
    }
  }
  for(const f of files){if(f.type.startsWith('image/')&&f.raw){const b64=await toB64(f.raw);parts.push({inlineData:{mimeType:f.type,data:b64}});}}
  if(txt)parts.push({text:txt});
  if(!parts.length)parts.push({text:'(file attached)'});

  await callGemini([...s.apiHistory,{role:'user',parts}],s);

  // Trigger summarization check
  if(s.messages.length % 50 === 0 && s.messages.length > 0){
    summarizeConversation();
  }
}

/* ══════════════════════════════════════════════════
   MODEL OVERRIDE HELPERS
══════════════════════════════════════════════════ */
const EXTERNAL_MODELS = ['gpt-4o','claude-3-5-sonnet'];
const MODEL_LABELS = {
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-2.5-pro'  : 'Gemini 2.5 Pro',
  'gpt-4o'          : 'GPT-4o',
  'claude-3-5-sonnet': 'Claude 3.5 Sonnet',
};

function onModelSelectChange(){
  const sel = $('model-select'); if(!sel) return;
  const val = sel.value;
  const lbl = $('active-model-label');
  const tag = $('key-required-tag');
  if(lbl) lbl.textContent = MODEL_LABELS[val] || val;
  if(tag) tag.style.display = EXTERNAL_MODELS.includes(val) ? 'block' : 'none';
}

function onCustomKeyInput(val){
  // Live feedback: highlight field red if external model selected without a key
  const sel = $('model-select');
  const field = $('user-api-key');
  if(!sel||!field) return;
  const needsKey = EXTERNAL_MODELS.includes(sel.value);
  field.style.borderColor = (needsKey && !val.trim())
    ? 'rgba(255,77,77,0.6)'
    : (val.trim() ? 'rgba(0,229,255,0.5)' : '');
}

function getActiveModel(){
  return MODEL_ID;
}

function getActiveKey(){
  const field = $('user-api-key');
  const custom = field ? field.value.trim() : '';
  return custom || API_KEY;
}

/* ══════════════════════════════════════════════════
   GEMINI STREAMING
══════════════════════════════════════════════════ */
const JARVIS_AGENT_TOOLS = {
  functionDeclarations: [
    {
      name: "execute_python_code",
      description: "CRITICAL: Use this tool to run Python scripts instead of outputting python markdown blocks. Calculates data, tests logic, or runs system scripts.",
      parameters: { type: "OBJECT", properties: { code: { type: "STRING", description: "The raw Python code string to execute." } }, required: ["code"] }
    },
    {
      name: "execute_bash_command",
      description: "CRITICAL: Use this tool to run bash/shell commands.",
      parameters: { type: "OBJECT", properties: { command: { type: "STRING", description: "The bash command to execute." } }, required: ["command"] }
    },
    {
      name: "read_file",
      description: "Reads a local file.",
      parameters: { type: "OBJECT", properties: { path: { type: "STRING", description: "Path to the file." } }, required: ["path"] }
    },
    {
      name: "write_file",
      description: "Writes content to a local file.",
      parameters: { type: "OBJECT", properties: { path: { type: "STRING", description: "Path to the file." }, content: { type: "STRING", description: "Content to write." } }, required: ["path", "content"] }
    },
    {
      name: "fetch_url_content",
      description: "Fetches live content from a given URL (web browsing). Returns the readable text of the page.",
      parameters: { type: "OBJECT", properties: { url: { type: "STRING", description: "The HTTP/HTTPS URL to fetch." } }, required: ["url"] }
    }
  ]
};

async function callGemini(newHistory,s){
  updateJarvisStatus('Transmitting command...', 'working-fast');
  let sysPr=($('sys-prompt-inp')?.value||DEFAULT_SYS).trim();
  
  // Inject Reasoning Mode
  sysPr += `\n\n[REASONING MODE: ${reasoning.toUpperCase()}]\n${REASONING_MODES[reasoning]}`;

  // Inject Agent Mode Context
  if(agentEnabled){
    sysPr += `\n\n[AGENT MODE ENABLED]\nYou are an Autonomous Agent. You have backend tools: execute_python_code, execute_bash_command, read_file, write_file, fetch_url_content.\nCRITICAL RULES:\n1. When asked to execute, run, or test code, YOU MUST CALL 'execute_python_code' directly. DO NOT output a \`\`\`python\`\`\` block in text. Just call the tool.\n2. When asked to run terminal commands, call 'execute_bash_command'.\n3. When asked to read or summarize a URL, call 'fetch_url_content'.\n4. Do not ask for permission, just execute.`;
  }

  // Inject Neural Memory
  if(neuralMemory.length){
    const memStr = neuralMemory.map(m => `- ${m.key}: ${m.value}`).join('\n');
    sysPr += `\n\n[NEURAL MEMORY - PREVIOUSLY LEARNED FACTS]:\n${memStr}`;
  }

  const reqBody={system_instruction:{parts:[{text:sysPr}]},contents:newHistory,generationConfig:{temperature:0.9,maxOutputTokens:2048}};
  reqBody.tools = [];
  if(searchEnabled) reqBody.tools.push({googleSearch:{}});
  if(agentEnabled) reqBody.tools.push(JARVIS_AGENT_TOOLS);
  if(reqBody.tools.length === 0) delete reqBody.tools;

  // Resolve active model + key (custom overrides take priority)
  const activeModel = getActiveModel();
  const activeKey   = getActiveKey();
  const url=`https://generativelanguage.googleapis.com/v1beta/models/${activeModel}:streamGenerateContent?key=${activeKey}&alt=sse`;

  isStreaming=true;
  const ia=$('input-area');if(ia)ia.classList.add('streaming');
  addTyping();showTB();

  const aiId=gid();
  const aiTime=tme();
  const savedSid=currentId;
  let fullText='',groundingMeta=null;

  const isExternalModel = !activeModel.startsWith('gemini');
  let res = null;

  try{
    if (!isExternalModel) {
      res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(reqBody)});
      if(!res.ok){const err=await res.json().catch(()=>({}));throw new Error(err?.error?.message||`HTTP ${res.status}`);}
    }

    removeTyping();

    // Build DOM bubble (NOT saved to session yet)
    const msgEl=$('messages');
    const row=document.createElement('div');
    row.className='msg-row ai';
    row.dataset.msgId=aiId;

    const body=document.createElement('div');
    body.className='msg-body';

    const sn=document.createElement('div');
    sn.className='msg-sender';
    sn.innerHTML='<span class="ai-core-dot"></span><span>JARVIS AI</span>';


    const acts=document.createElement('div');
    acts.className='msg-actions';
    acts.innerHTML=`<button class="act-btn" onclick="copyMsg(this)"><svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button><button class="act-btn" onclick="regenMsg(this)"><svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 .49-3.5"/></svg></button><button class="act-btn" onclick="deleteMsg(this)"><svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg></button>`;

    const bub=document.createElement('div');
    bub.className='bubble ai';
    streamBubble=bub;
    streamCursor=document.createElement('span');
    streamCursor.className='tw-cursor';
    bub.appendChild(streamCursor);

    const rr=document.createElement('div');
    rr.className='rating-row';
    rr.innerHTML=`<button class="rate-btn" onclick="rateMsg('${aiId}','up',this)" title="Helpful">👍</button><button class="rate-btn" onclick="rateMsg('${aiId}','down',this)" title="Unhelpful">👎</button><button class="branch-btn" onclick="branchFrom('${aiId}')">Branch</button>`;

    const tDiv=document.createElement('div');
    tDiv.className='msg-time';
    tDiv.textContent=aiTime;

    body.appendChild(sn);
    body.appendChild(acts);
    body.appendChild(bub);
    body.appendChild(rr);
    body.appendChild(tDiv);
    row.appendChild(body);

    if(msgEl){
      msgEl.appendChild(row);
      msgEl.scrollTop=msgEl.scrollHeight;
    }

    // Stream tokens
    let pendingFunctionCall = null;

    if (isExternalModel) {
      const payload = {
        type: 'generate_text',
        selected_model: activeModel,
        custom_api_key: activeKey,
        history: newHistory,
        prompt: newHistory[newHistory.length-1]?.parts?.[0]?.text || ''
      };

      await new Promise((resolve, reject) => {
        let streamTimeout = setTimeout(() => reject(new Error('Backend timeout')), 30000);
        
        const streamHandler = (event) => {
          try {
            const data = JSON.parse(event.data);
            if (data.status === 'stream_chunk') {
              clearTimeout(streamTimeout);
              streamTimeout = setTimeout(() => reject(new Error('Stream timeout')), 30000);
              
              if (data.output) {
                fullText += data.output;
                incTok(data.output.length);
                if(streamBubble && streamCursor){
                  streamBubble.insertBefore(document.createTextNode(data.output), streamCursor);
                  if(msgEl&&msgEl.scrollHeight-msgEl.scrollTop-msgEl.clientHeight<140)msgEl.scrollTop=msgEl.scrollHeight;
                }
              }
            } else if (data.status === 'stream_end' || data.status === 'success') {
              ws.removeEventListener('message', streamHandler);
              clearTimeout(streamTimeout);
              resolve();
            } else if (data.status === 'error') {
              ws.removeEventListener('message', streamHandler);
              clearTimeout(streamTimeout);
              reject(new Error(data.message));
            }
          } catch(e) {}
        };
        ws.addEventListener('message', streamHandler);
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(payload));
        } else {
          reject(new Error('WebSocket not connected'));
        }
      });
    } else {
      const reader=res.body.getReader();const decoder=new TextDecoder();let buffer='';
      while(true){
        const{done,value}=await reader.read();if(done)break;
        buffer+=decoder.decode(value,{stream:true});
        const lines=buffer.split('\n');buffer=lines.pop();
        for(const line of lines){
          if(!line.startsWith('data:'))continue;
          const data=line.slice(5).trim();if(!data||data==='[DONE]')continue;
          try{
            const chunk=JSON.parse(data);
            if(chunk.candidates?.[0]?.groundingMetadata)groundingMeta=chunk.candidates[0].groundingMetadata;
            const parts=chunk.candidates?.[0]?.content?.parts;
            if(parts){
              for(const part of parts){
                if(part.text){
                  fullText+=part.text;incTok(part.text.length);
                  if(streamBubble&&streamCursor){
                    streamBubble.insertBefore(document.createTextNode(part.text),streamCursor);
                    if(msgEl&&msgEl.scrollHeight-msgEl.scrollTop-msgEl.clientHeight<140)msgEl.scrollTop=msgEl.scrollHeight;
                  }
                }
                if(part.functionCall){
                  pendingFunctionCall = part.functionCall;
                }
              }
            }
          }catch{}
        }
      }
    }

    // Finalize bubble
    if(streamBubble){
      streamBubble.innerHTML=fmtText(fullText);
      if(groundingMeta)streamBubble.appendChild(mkGrounding(groundingMeta));
      streamBubble.querySelectorAll('pre code').forEach(b=>{try{Prism.highlightElement(b);}catch{}});
      // collapsible check
      setTimeout(()=>{
        const bub2=row.querySelector('.bubble.ai');
        if(bub2&&bub2.scrollHeight>165&&!bub2.dataset.coll){
          bub2.dataset.coll='1';
          const inner=document.createElement('div');inner.className='bubble-inner';
          while(bub2.firstChild)inner.appendChild(bub2.firstChild);
          bub2.classList.add('bubble-collapsible');bub2.appendChild(inner);
          const cb=document.createElement('button');cb.className='collapse-btn';cb.textContent='▼ Show full response';
          cb.onclick=()=>{bub2.classList.toggle('bubble-collapsible');cb.textContent=bub2.classList.contains('bubble-collapsible')?'▼ Show full response':'▲ Collapse';};
          bub2.appendChild(cb);
        }
      },100);
      streamBubble=null;streamCursor=null;
    }

    // ✅ PERSIST only after full text received
    const parts = [];
    if(fullText) parts.push({text: fullText});
    if(pendingFunctionCall) parts.push({functionCall: pendingFunctionCall});

    if(parts.length && sessions[savedSid]){
      sessions[savedSid].apiHistory=[...newHistory,{role:'model',parts}];
      if(fullText) {
        sessions[savedSid].messages.push({id:aiId,role:'ai',text:fullText,time:aiTime,grounding:groundingMeta||null});
        // Auto-title after first exchange
        const uMsgs=sessions[savedSid].messages.filter(m=>m.role==='user');
        if(uMsgs.length===1)autoTitle(savedSid,newHistory[newHistory.length-1]?.parts?.[0]?.text||'',fullText);
      }
      persist();
    }

    sfxRecv();trackUsage(tokenCount);sendNotif(fullText);
    if(ttsEnabled&&fullText)speakText(fullText);

    if (typeof mermaid !== 'undefined') {
      const fr=document.querySelector(`.msg-row[data-msg-id="${aiId}"]`);
      if (fr) {
        fr.querySelectorAll('.mermaid').forEach(b => {
          try { mermaid.init(undefined, b); } catch(e) {}
        });
        renderCharts(fr);
        addCanvasBtns(fr.querySelector('.bubble'));
      }
    }

    // Agentic Function Call Execution
    if (pendingFunctionCall && wsConnected) {
      const fnName = pendingFunctionCall.name;
      const fnArgs = pendingFunctionCall.args || {};
      const execId = gid();
      const fnUiId = gid();
      
      // Add temporary loading bubble
      const fnBubMsg = `⚙️ **Agent Action:** \`${fnName}\`\n\`\`\`json\n${JSON.stringify(fnArgs, null, 2)}\n\`\`\``;
      appendBubble('ai', fnBubMsg, tme(), true, fnUiId, null, null);
      
      // Create WS handler
      const fnHandler = (e) => {
        const d = JSON.parse(e.data);
        if (d.id === execId) {
          ws.removeEventListener('message', fnHandler);
          let outText = d.output || d.content || d.message || '';
          if (d.files) outText = d.files.join('\n');
          if (d.status === 'success' || d.status === 'ok') {
            if (!outText) outText = '(Action completed successfully)';
          } else {
            outText = `[ERROR] ${outText}`;
          }
          
          // Truncate output if too massive to prevent breaking the next prompt
          if(outText.length > 8000) outText = outText.substring(0, 8000) + '... (Output truncated)';
          
          // Inject functionResponse into history
          sessions[savedSid].apiHistory.push({
            role: 'function',
            parts: [{
              functionResponse: {
                name: fnName,
                response: { name: fnName, content: outText }
              }
            }]
          });
          persist();
          
          // Update the UI bubble
          const uiBub = document.querySelector(`.msg-row[data-msg-id="${fnUiId}"] .bubble`);
          if(uiBub) {
            uiBub.innerHTML = fmtText(`${fnBubMsg}\n\n**Result:**\n\`\`\`text\n${outText}\n\`\`\``);
            sessions[savedSid].messages.push({id:fnUiId,role:'ai',text:`${fnBubMsg}\n\n**Result:**\n\`\`\`text\n${outText}\n\`\`\``,time:tme()});
            persist();
          }
          
          // Automatically re-trigger Gemini with the new history
          callGemini(sessions[savedSid].apiHistory, savedSid);
        }
      };
      
      ws.addEventListener('message', fnHandler);
      
      // Dispatch correct payload
      if (fnName === 'execute_python_code') {
        ws.send(JSON.stringify({ type: 'live_execute', lang: 'python', code: fnArgs.code, id: execId }));
      } else if (fnName === 'execute_bash_command') {
        ws.send(JSON.stringify({ type: 'command', command: fnArgs.command, id: execId }));
      } else if (fnName === 'read_file') {
        ws.send(JSON.stringify({ type: 'fs_operation', op: 'read', path: fnArgs.path, id: execId }));
      } else if (fnName === 'write_file') {
        ws.send(JSON.stringify({ type: 'fs_operation', op: 'write', path: fnArgs.path, content: fnArgs.content, id: execId }));
      } else if (fnName === 'fetch_url_content') {
        ws.send(JSON.stringify({ type: 'fetch_url', url: fnArgs.url, id: execId }));
      }
    }

  }catch(err){
    updateJarvisStatus('Error encountered', 'error-state');
    removeTyping();
    const fr=document.querySelector(`.msg-row[data-msg-id="${aiId}"]`);if(fr)fr.remove();
    streamBubble=null;streamCursor=null;
    const errText=`⚠️ Error: ${err.message}`;
    if(sessions[savedSid]){sessions[savedSid].messages.push({id:gid(),role:'ai',text:errText,time:aiTime});persist();}
    appendBubble('ai',errText,aiTime,false,gid(),null,null);
    sfxErr();
  }

  hideTB();const ia2=$('input-area');if(ia2)ia2.classList.remove('streaming');isStreaming=false;
  updateJarvisStatus('JARVIS AI', 'idle');
}

/* ══════════════════════════════════════════════════
   SPLIT CHAT
══════════════════════════════════════════════════ */
async function splitSend(){
  const txt=($('split-inp')?.value||'').trim();if(!txt||!API_KEY)return;
  $('split-inp').value='';
  ['a','b'].forEach(p=>{
    const msgs=$(`pane-${p}-msgs`);if(!msgs)return;
    const ub=document.createElement('div');ub.className='pane-bub user';ub.textContent=txt;
    msgs.appendChild(ub);msgs.scrollTop=msgs.scrollHeight;
  });
  await Promise.all(['a','b'].map(p=>streamPane(p,txt)));
}
async function streamPane(pane,txt){
  const msgs=$(`pane-${pane}-msgs`);if(!msgs)return;
  const model=($(`pane-${pane}-sel`)?.value)||'gemini-2.5-flash';
  const sn=document.createElement('div');sn.className='pane-sender';sn.textContent='JARVIS AI';msgs.appendChild(sn);
  const bub=document.createElement('div');bub.className='pane-bub ai';
  const cur=document.createElement('span');cur.className='tw-cursor';bub.appendChild(cur);
  msgs.appendChild(bub);msgs.scrollTop=msgs.scrollHeight;
  const url=`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?key=${API_KEY}&alt=sse`;
  let full='';
  try{
    const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({system_instruction:{parts:[{text:($('sys-prompt-inp')?.value||DEFAULT_SYS).trim()}]},contents:[{role:'user',parts:[{text:txt}]}],generationConfig:{temperature:0.9,maxOutputTokens:1024}})});
    if(!res.ok)throw new Error(`HTTP ${res.status}`);
    const reader=res.body.getReader();const decoder=new TextDecoder();let buf='';
    while(true){
      const{done,value}=await reader.read();if(done)break;
      buf+=decoder.decode(value,{stream:true});
      const lines=buf.split('\n');buf=lines.pop();
      for(const line of lines){
        if(!line.startsWith('data:'))continue;
        const d=line.slice(5).trim();if(!d||d==='[DONE]')continue;
        try{const chunk=JSON.parse(d);const tok=chunk.candidates?.[0]?.content?.parts?.[0]?.text;if(tok){full+=tok;bub.insertBefore(document.createTextNode(tok),cur);msgs.scrollTop=msgs.scrollHeight;}}catch{}
      }
    }
    bub.innerHTML=fmtText(full);
    bub.querySelectorAll('pre code').forEach(b=>{try{Prism.highlightElement(b);}catch{}});
  }catch(e){bub.innerHTML=`<span style="color:#ff5a5a;">⚠️ ${esc(e.message)}</span>`;}
}

/* ══════════════════════════════════════════════════
   TERMINAL
══════════════════════════════════════════════════ */
function tryWS(){
  try{
    updateJarvisStatus('Connecting to bridge...', 'working-slow');
    ws=new WebSocket(WS_URL);
    ws.onopen=()=>{
      wsConnected=true;
      updateJarvisStatus('JARVIS AI', 'idle');
      const l=$('ws-led'),t=$('ws-txt');
      if(l)l.classList.add('on');if(t)t.textContent='Bridge connected — '+WS_URL;
      termLog('sys','✅ Bridge connected.');
      // Fetch long-term memory
      ws.send(JSON.stringify({type: 'get_memory'}));
    };
    ws.onmessage=e=>{
      try{
        const d=JSON.parse(e.data);
        if(d.type === 'status_update'){
          updateJarvisStatus(d.status, d.style);
          return;
        }
        if(d.type === 'system_stats'){
            if(d.cpu!==undefined){
                const b=$('stat-cpu-bar'), v=$('stat-cpu-text');
                if(b) b.style.width=d.cpu+'%';
                if(v) v.innerHTML=d.cpu+'%';
                const tb=$('topbar-cpu-bar'), tv=$('topbar-cpu');
                if(tb) tb.style.width=d.cpu+'%';
                if(tv) tv.textContent=d.cpu+'%';
            }
            if(d.ram!==undefined){
                const b=$('stat-ram-bar'), v=$('stat-ram-text');
                if(b) b.style.width=d.ram+'%';
                if(v) v.innerHTML=d.ram+'%';
                const tb=$('topbar-mem-bar'), tv=$('topbar-mem');
                if(tb) tb.style.width=d.ram+'%';
                if(tv) tv.textContent=d.ram+'%';
            }
            if(d.disk!==undefined){
                const b=$('stat-disk-bar'), v=$('stat-disk-text');
                if(b) b.style.width=d.disk+'%';
                if(v) v.innerHTML=d.disk+'%';
            }
            return; // Intercept it; do not pass to the chat UI
        } else if(d.type === 'stats') { // Keep old handler for battery/network if still sent by any legacy system
            if(d.battery!==undefined){
                const b=$('b-bat'),v=$('bv-bat');
                if(b)b.style.width=d.battery+'%';
                if(v)v.textContent=(d.plugged?'⚡':'')+d.battery+'%';
                if(b)b.style.background=d.battery<20?'#ff5a5a':d.battery<50?'#ffaa44':'#44ff88';
            }
            if(d.download){const n=$('net-dl');if(n)n.textContent=d.download;const tn=$('topbar-net');if(tn)tn.textContent=d.download;}
            if(d.upload){const n=$('net-ul');if(n)n.textContent=d.upload;}
            if(d.latency){const n=$('net-lat');if(n)n.textContent=d.latency;}
        } else if(d.type === 'get_memory_response') {
            neuralMemory = d.data || [];
            renderMemoryUI();
        } else if(d.type === 'update_memory_response' || d.type === 'delete_memory_response') {
            ws.send(JSON.stringify({type: 'get_memory'})); // Refresh
        } else if(d.type === 'query_kb_response') {
            kbResults = d.data || [];
        } else if(d.type === 'fs_operation_response'){
            if(d.files) renderTree(d.files);
            if(d.content !== undefined){
                if(monacoEditor){
                    monacoEditor.setValue(d.content);
                    const ext = activeFile.split('.').pop();
                    const lang = ext==='py'?'python':ext==='js'?'javascript':ext==='ts'?'typescript':ext==='html'?'html':ext==='css'?'css':'text';
                    monaco.editor.setModelLanguage(monacoEditor.getModel(), lang);
                }
            }
        } else if(d.type==='command_result' || d.type === 'command_response'){
            const out = d.output || d.message || '';
            d.status==='error'?termLog('err', out):(out||'').split('\n').forEach(l=>termLog('out',l||' '));
            sfxRecv();
        } else if(d.type==='pong') {
            termLog('sys','Pong ✓');
        }
      }catch{}
    };
    ws.onclose=()=>{
      wsConnected=false;
      const l=$('ws-led'),t=$('ws-txt');
      if(l)l.classList.remove('on');if(t)t.textContent='Bridge disconnected — reconnecting to '+WS_URL+'...';
      setTimeout(tryWS,10000);
    };
    ws.onerror=()=>{};
  }catch{}
}
function termLog(type,text){
  const out=$('term-out');if(!out)return;
  const line=document.createElement('div');line.className=`tl ${type}`;line.textContent=text;
  out.appendChild(line);out.scrollTop=out.scrollHeight;
}
function runCmd(){
  const inp=$('term-inp');if(!inp)return;
  const cmd=inp.value.trim();if(!cmd)return;
  termLog('cmd',cmd);termHist.unshift(cmd);termHistIdx=-1;inp.value='';
  if(!wsConnected){termLog('err','Bridge not connected. Run: python jarvis_bridge.py');sfxErr();return;}
  if(cmd==='clear'){clearTerm();return;}if(cmd==='help'){termHelp();return;}if(cmd==='ping'){ws.send(JSON.stringify({type:'ping'}));termLog('sys','Ping sent...');return;}
  try{ws.send(JSON.stringify({type:'command',command:cmd}));termLog('sys','Executing...');sfxSend();}catch{termLog('err','Failed.');}
}
function termKey(e){
  if(e.key==='Enter'){runCmd();return;}
  if(e.key==='ArrowUp'){e.preventDefault();if(termHistIdx<termHist.length-1){termHistIdx++;const i=$('term-inp');if(i)i.value=termHist[termHistIdx]||'';}}
  if(e.key==='ArrowDown'){e.preventDefault();if(termHistIdx>0){termHistIdx--;const i=$('term-inp');if(i)i.value=termHist[termHistIdx]||'';}else{termHistIdx=-1;const i=$('term-inp');if(i)i.value='';}}
}
function clearTerm(){const o=$('term-out');if(o)o.innerHTML='';termLog('sys','Terminal cleared.');}
function termHelp(){termLog('sys','── JARVIS Terminal ──');termLog('out','Any shell command → runs via bridge');termLog('out','clear, ping, help');termLog('sys','↑↓ = command history');}

/* ══════════════════════════════════════════════════
   VOICE
══════════════════════════════════════════════════ */
function toggleVoice(){
  if(!('webkitSpeechRecognition' in window||'SpeechRecognition' in window)){showToast('Voice not supported');return;}
  if(isRecording){voiceRec?.stop();return;}
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  voiceRec=new SR();voiceRec.continuous=false;voiceRec.interimResults=true;voiceRec.lang='en-US';
  const vb=$('voice-btn');
  voiceRec.onstart=()=>{isRecording=true;if(vb)vb.classList.add('rec');showToast('🎤 Listening...');};
  voiceRec.onresult=e=>{const t=Array.from(e.results).map(r=>r[0].transcript).join('');const mi=$('msg-inp');if(mi){mi.value=t;autoResize(mi);updateCharBar(mi);}};
  voiceRec.onend=()=>{
    isRecording=false;if(vb)vb.classList.remove('rec');
    const mi=$('msg-inp');
    if(mi && mi.value.trim() !== '') {
      setTimeout(()=>sendMsg(), 300);
    }
  };
  voiceRec.onerror=()=>{isRecording=false;if(vb)vb.classList.remove('rec');};
  voiceRec.start();
}
function toggleTTS(){
  ttsEnabled=!ttsEnabled;
  const tb=$('tts-btn');if(tb)tb.classList.toggle('on',ttsEnabled);
  if(!ttsEnabled&&window.speechSynthesis)window.speechSynthesis.cancel();
  showToast(ttsEnabled?'Voice On 🔊':'Voice Off 🔇');
}
function speakText(text){
  if(!window.speechSynthesis)return;
  window.speechSynthesis.cancel();
  const plain=text.replace(/[#*`_~]/g,'').replace(/<[^>]+>/g,'');
  const utt=new SpeechSynthesisUtterance(plain);utt.rate=1.05;utt.pitch=0.9;
  const pref=window.speechSynthesis.getVoices().find(v=>/google|samantha|karen|daniel/i.test(v.name));
  if(pref)utt.voice=pref;
  window.speechSynthesis.speak(utt);
}

/* ══════════════════════════════════════════════════
   WORKSPACE
══════════════════════════════════════════════════ */
function initMonaco(){
  if(monacoEditor)return;
  require.config({ paths: { vs: 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.44.0/min/vs' } });
  require(['vs/editor/editor.main'], function() {
    monacoEditor = monaco.editor.create($('monaco-container'), {
      value: "// Select a file to edit",
      language: 'javascript',
      theme: 'vs-dark',
      automaticLayout: true,
      fontSize: 13,
      minimap: { enabled: false }
    });
  });
}

function refreshTree(){
  if(!wsConnected){showToast('Bridge not connected');return;}
  ws.send(JSON.stringify({type:'fs_operation', op:'list', path:'.' }));
}

function renderTree(files){
  const el=$('tree-list'); if(!el)return;
  el.innerHTML='';
  files.sort().forEach(f=>{
    const div=document.createElement('div');
    div.className='tree-item'+(activeFile===f?' active':'');
    div.textContent=(f.includes('.')?'📄 ':'📁 ')+f;
    div.onclick=()=>openFile(f);
    el.appendChild(div);
  });
}

async function openFile(name){
  if(!wsConnected)return;
  activeFile=name;
  $('active-file-name').textContent=name;
  ws.send(JSON.stringify({type:'fs_operation', op:'read', path:name, id: 'read_'+name }));
}

async function saveActiveFile(){
  if(!monacoEditor||!activeFile||!wsConnected)return;
  const content = monacoEditor.getValue();
  ws.send(JSON.stringify({type:'fs_operation', op:'write', path:activeFile, content }));
  showToast(`Saved ${activeFile} ✓`);
}

function closeEditor(){
  activeFile=null;
  $('active-file-name').textContent='No file selected';
  if(monacoEditor)monacoEditor.setValue('// Select a file to edit');
}

/* ══════════════════════════════════════════════════
   PLUGINS
══════════════════════════════════════════════════ */
function runCalc(){const i=$('calc-inp');if(!i)return;try{$('calc-res').textContent='= '+Function('"use strict";return ('+i.value+')')();}catch{$('calc-res').textContent='Invalid expression';}}
function runConvert(){
  const val=parseFloat($('unit-val')?.value),from=$('unit-from')?.value,to=$('unit-to')?.value;
  if(isNaN(val)){const r=$('unit-res');if(r)r.textContent='Enter a number';return;}
  const table={km:{miles:0.621371,m:1000},miles:{km:1.60934,m:1609.34},kg:{lbs:2.20462},lbs:{kg:0.453592},m:{ft:3.28084,km:0.001},ft:{m:0.3048},c:{f:v=>v*9/5+32},f:{c:v=>(v-32)*5/9}};
  const conv=table[from]?.[to];const r=$('unit-res');
  if(conv===undefined){if(r)r.textContent='Conversion not supported';return;}
  if(r)r.textContent=`${val} ${from} = ${(typeof conv==='function'?conv(val):val*conv).toFixed(4)} ${to}`;
}
function initWorldClock(){
  const zones=[['Lagos','Africa/Lagos'],['London','Europe/London'],['New York','America/New_York'],['Tokyo','Asia/Tokyo'],['Dubai','Asia/Dubai'],['Sydney','Australia/Sydney']];
  function update(){
    const el=$('world-clk');if(!el)return;el.innerHTML='';
    zones.forEach(([city,tz])=>{
      const t=new Date().toLocaleTimeString('en',{timeZone:tz,hour:'2-digit',minute:'2-digit'});
      const d=document.createElement('div');d.style.cssText='background:#0a1828;border:1px solid #0ff2cc18;border-radius:5px;padding:4px 6px;';
      d.innerHTML=`<div style="font-size:9px;color:#5a8a9a;">${city}</div><div style="font-size:12px;color:var(--ac);font-variant-numeric:tabular-nums;">${t}</div>`;
      el.appendChild(d);
    });
  }
  update();setInterval(update,1000);
}
function runB64(mode){
  const i=$('b64-inp'),r=$('b64-res');if(!i||!r)return;
  try{r.textContent=mode==='enc'?btoa(unescape(encodeURIComponent(i.value))):decodeURIComponent(escape(atob(i.value)));}
  catch{r.textContent='Invalid input';}
}
async function fetchWeather(){
  const city=$('weather-city').value.trim(),res=$('weather-res');
  if(!city){showToast('Enter a city');return;}
  res.textContent='Fetching...';
  try{
    const gRes=await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`);
    const gData=await gRes.json();
    if(!gData.results?.length){res.textContent='City not found';return;}
    const {latitude,longitude,name,country}=gData.results[0];
    const wRes=await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current_weather=true`);
    const wData=await wRes.json();
    const {temperature,windspeed,weathercode}=wData.current_weather;
    const icons={0:'☀️',1:'🌤️',2:'⛅',3:'☁️',45:'🌫️',48:'🌫️',51:'🌧️',53:'🌧️',55:'🌧️',61:'🌧️',63:'🌧️',65:'🌧️',71:'❄️',73:'❄️',75:'❄️',80:'🌦️',81:'🌦️',82:'🌦️',95:'⛈️'};
    const icon=icons[weathercode]||'🌡️';
    res.innerHTML=`<div style="font-size:14px;color:var(--ac);">${icon} ${name}, ${country}</div><div style="font-size:22px;margin:5px 0;">${temperature}°C</div><div style="font-size:11px;color:#5a8a9a;">Wind: ${windspeed} km/h</div>`;
  }catch{res.textContent='Error fetching weather';}
}
function runCode(){
  const code=$('run-code').value.trim(),lang=$('run-lang').value;
  if(!code){showToast('Enter code to run');return;}
  if(!wsConnected){showToast('Bridge not connected');return;}
  $('run-res').textContent='Executing...';
  const id=gid();
  const handler=(e)=>{
    const d=JSON.parse(e.data);
    if(d.type==='live_execute_response' && d.id===id){
        ws.removeEventListener('message',handler);
        $('run-res').textContent=d.output||(d.status==='success'?'(Execution finished)':'Error');
        if(d.status==='error')sfxErr(); else sfxRecv();
    }
  };
  ws.addEventListener('message',handler);
  ws.send(JSON.stringify({type:'live_execute',code,lang,id}));
  sfxSend();
}
function cloneRepo(){
  const url=$('git-url').value.trim(),dir=$('git-dir').value.trim();
  if(!url){showToast('Enter repository URL');return;}
  if(!wsConnected){showToast('Bridge not connected');return;}
  $('git-res').textContent='Cloning...';
  const id=gid();
  const handler=(e)=>{
    const d=JSON.parse(e.data);
    if(d.type==='github_clone_response' && d.id===id){
        ws.removeEventListener('message',handler);
        $('git-res').textContent=d.output||(d.status==='success'?'Cloned successfully ✓':'Error');
        if(d.status==='error')sfxErr(); else {sfxRecv(); refreshTree();}
    }
  };
  ws.addEventListener('message',handler);
  ws.send(JSON.stringify({type:'github_clone',url,dir:dir||'cloned_repo',id}));
  sfxSend();
}

/* ══════════════════════════════════════════════════
   CHART.JS RENDERING
══════════════════════════════════════════════════ */
function renderCharts(el) {
  if (typeof Chart === 'undefined') return;
  el.querySelectorAll('canvas[data-chartdef]').forEach(canvas => {
    if (canvas.dataset.rendered) return;
    canvas.dataset.rendered = '1';
    try {
      const config = JSON.parse(decodeURIComponent(canvas.dataset.chartdef));
      // Apply JARVIS dark theme defaults
      Chart.defaults.color = '#7a9db0';
      Chart.defaults.borderColor = 'rgba(0,229,255,0.1)';
      if (config.options) {
        config.options.plugins = config.options.plugins || {};
        config.options.plugins.legend = config.options.plugins.legend || { labels: { color: '#7a9db0' } };
      }
      new Chart(canvas, config);
    } catch(e) {
      canvas.insertAdjacentHTML('afterend', `<div style="color:#ff4466;font-size:11px;">⚠️ Chart error: ${esc(e.message)}</div>`);
    }
  });
}

/* ══════════════════════════════════════════════════
   CANVAS MODE
══════════════════════════════════════════════════ */
let canvasEditor = null;
let canvasCurrentLang = 'plaintext';
let canvasCurrentCode = '';

function addCanvasBtns(bub) {
  bub.querySelectorAll('pre code').forEach(codeEl => {
    if (codeEl.dataset.canvasDone) return;
    codeEl.dataset.canvasDone = '1';
    const lang = (codeEl.className.replace('language-','') || 'code');
    const btn = document.createElement('button');
    btn.className = 'term-btn';
    btn.style.cssText = 'position:absolute;top:8px;right:8px;font-size:10px;opacity:0.7;';
    btn.textContent = '⛶ Canvas';
    btn.onclick = () => openCanvas(codeEl.textContent, lang);
    const pre = codeEl.parentElement;
    pre.style.position = 'relative';
    pre.appendChild(btn);
  });
}

function openCanvas(code, lang) {
  canvasCurrentCode = code;
  canvasCurrentLang = lang || 'plaintext';
  const overlay = $('canvas-overlay');
  overlay.style.display = 'flex';
  const badge = $('canvas-lang-badge');
  if (badge) badge.textContent = lang;

  // Init or update Monaco
  if (!canvasEditor) {
    require.config({ paths: { vs: 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.44.0/min/vs' } });
    require(['vs/editor/editor.main'], () => {
      canvasEditor = monaco.editor.create($('canvas-monaco'), {
        value: code,
        language: lang === 'none' ? 'plaintext' : lang,
        theme: 'vs-dark',
        fontSize: 14,
        minimap: { enabled: true },
        scrollBeyondLastLine: false,
        automaticLayout: true,
        wordWrap: 'on',
      });
    });
  } else {
    canvasEditor.setValue(code);
    const model = canvasEditor.getModel();
    if (model) monaco.editor.setModelLanguage(model, lang === 'none' ? 'plaintext' : lang);
  }
}

function closeCanvas() {
  const overlay = $('canvas-overlay');
  overlay.style.display = 'none';
}

function copyCanvas() {
  const code = canvasEditor ? canvasEditor.getValue() : canvasCurrentCode;
  navigator.clipboard.writeText(code).then(() => showToast('Copied to clipboard ✓'));
}

function downloadCanvas() {
  const code = canvasEditor ? canvasEditor.getValue() : canvasCurrentCode;
  const extMap = { python:'py', javascript:'js', typescript:'ts', html:'html', css:'css', json:'json', bash:'sh', sql:'sql' };
  const ext = extMap[canvasCurrentLang] || 'txt';
  const blob = new Blob([code], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `jarvis_canvas.${ext}`;
  a.click();
}

/* ══════════════════════════════════════════════════
   SHARE CHAT
══════════════════════════════════════════════════ */
function shareChat() {
  const overlay = $('share-overlay');
  if (!overlay) return;
  overlay.style.display = 'flex';
  $('share-link-box').style.display = 'none';
  $('share-status').textContent = '';
  $('share-gen-btn').textContent = 'Generate Link';
  $('share-gen-btn').disabled = false;
}

function closeShareOverlay() {
  const overlay = $('share-overlay');
  if (overlay) overlay.style.display = 'none';
}

async function generateShareLink() {
  const s = sessions[currentId];
  if (!s || !s.messages.length) { showToast('No messages to share'); return; }
  if (!current_user_id) { showToast('Must be logged in to share'); return; }

  const btn = $('share-gen-btn');
  btn.textContent = 'Generating...';
  btn.disabled = true;
  $('share-status').textContent = 'Saving conversation to server...';

  try {
    const shareId = gid();
    const payload = {
      id: shareId,
      title: s.title || 'Shared Chat',
      messages: s.messages.map(m => ({ role: m.role, text: m.text, time: m.time })),
      created_at: new Date().toISOString(),
      user_id: current_user_id,
    };

    const { error } = await supabaseClient.from('shared_chats').insert(payload);
    if (error) throw error;

    const shareURL = `${window.location.origin}${window.location.pathname}?share=${shareId}`;
    const inp = $('share-link-inp');
    inp.value = shareURL;
    $('share-link-box').style.display = 'block';
    $('share-status').textContent = '✓ Link generated! Click to copy.';
    inp.onclick = () => { navigator.clipboard.writeText(shareURL).then(() => showToast('Link copied! 🔗')); };
    btn.textContent = 'Regenerate';
    btn.disabled = false;
  } catch(e) {
    $('share-status').textContent = `Error: ${e.message}`;
    btn.textContent = 'Generate Link';
    btn.disabled = false;
  }
}

async function loadSharedChat(shareId) {
  try {
    const { data, error } = await supabaseClient.from('shared_chats').select('*').eq('id', shareId).single();
    if (error || !data) { showToast('Shared chat not found'); return; }

    // Hide auth, sidebar, input — read-only view
    const authOverlay = $('auth-overlay');
    if (authOverlay) authOverlay.style.display = 'none';
    const inputArea = $('input-area');
    if (inputArea) inputArea.style.display = 'none';
    document.title = `${data.title} — JARVIS Shared Chat`;

    const el = $('messages');
    if (!el) return;
    el.innerHTML = '';

    const banner = document.createElement('div');
    banner.style.cssText = 'text-align:center;padding:12px;font-size:11px;color:#5a8a9a;letter-spacing:1px;border-bottom:1px solid rgba(0,229,255,0.08);margin-bottom:12px;';
    banner.textContent = `📖 Read-only shared chat: "${data.title}"`;
    el.appendChild(banner);

    data.messages.forEach(m => appendBubble(m.role, m.text, m.time, false, gid(), null, null));
  } catch(e) {
    showToast('Failed to load shared chat');
  }
}

// Check for share link on load
(function checkShareParam() {
  const params = new URLSearchParams(window.location.search);
  const shareId = params.get('share');
  if (shareId) {
    // Wait for DOM ready
    document.addEventListener('DOMContentLoaded', () => loadSharedChat(shareId));
  }
})();

/* ══════════════════════════════════════════════════
   PWA SERVICE WORKER REGISTRATION
══════════════════════════════════════════════════ */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
