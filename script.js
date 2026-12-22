"use strict";
const $=id=>document.getElementById(id), W=200,H=280,S=8,FIT_MARGIN=3;
// Sharpie Fine: stima del tratto su carta 0,60 mm; passo di riempimento 0,30 mm.
// La larghezza reale varia con pressione, carta e pennarello.
const PEN_WIDTH=0.60,FILL_PITCH=0.30;
const PENS=[
 {name:"Nero",hex:"#171719"},{name:"Blu",hex:"#2457ad"},{name:"Azzurro",hex:"#009bd0"},
 {name:"Verde menta",hex:"#63c58c"},{name:"Verde",hex:"#009642"},{name:"Verde lime",hex:"#80c52e"},
 {name:"Giallo",hex:"#efd327"},{name:"Arancione",hex:"#f47a20"},{name:"Rosa",hex:"#e71a83"},
 {name:"Viola",hex:"#6632a1"},{name:"Rosso",hex:"#d32229"},{name:"Marrone chiaro",hex:"#b78555"}
];
const ROTATIONS=[0,90,180,270];
const canvas=$("canvas"),ctx=canvas.getContext("2d");
let image=null,layout={x:W/2,y:H/2,w:150,angle:0},colors=[],penIds=[],paths=[],box=null,showPaths=false,multi=true,drag=null;
let demoMode=false,opening=false;
let port=null,reader=null,writer=null,connected=false,ready=false,active=false,paused=false,abort=false,pending=null,heartbeat=null,readTask=null;
let finishedUntil=0, finishTimer=null, imageLoad=0;
let cfg={x:0,y:0,ix:0,iy:0},pos={x:0,y:0,home:false,sx:0,sy:0};
const sleep=ms=>new Promise(r=>setTimeout(r,ms)), clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const state=s=>{$("state").textContent=s}, log=s=>{const el=$("log");el.textContent=(el.textContent+s+"\n").slice(-18000);el.scrollTop=el.scrollHeight};
const calibrated=()=>cfg.x>=100&&cfg.y>=100;
// I file di progetto conservano i pixel originali e i parametri, non comandi
// eseguibili né calibrazione. I tracciati vengono rigenerati e validati.
const PROJECT_VERSION=1,PROJECT_LIMIT=35*1024*1024;
let sourceBlob=null,projectBusy=false,routeReduction=0,repeatReady=false;
const cropIds=["cropL","cropR","cropT","cropB"];
const liveCanvas=$("liveCanvas"),liveCtx=liveCanvas.getContext("2d");
let liveOn=false,marker=null,penIsDown=false,job=null,jobTicker=null,estimateCache=null;
const origin={x:0,y:H};
function setProjectBusy(v){projectBusy=v;controls()}
function decodeImage(blob){
  if(!blob||!["image/png","image/jpeg"].includes(blob.type))return Promise.reject(Error("Formato immagine non valido."));
  return new Promise((resolve,reject)=>{
    const u=URL.createObjectURL(blob),im=new Image();
    im.onload=()=>{URL.revokeObjectURL(u);if(!im.width||!im.height)reject(Error("Immagine non valida."));else resolve(im)};
    im.onerror=()=>{URL.revokeObjectURL(u);reject(Error("Immagine non leggibile."))};im.src=u;
  });
}
function blobDataURL(blob){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error("Impossibile leggere l’immagine."));reader.readAsDataURL(blob)})}
function projectSettings(){
  const cropValues=cropIds.map(id=>Number($(id).value));
  return {layout:{...layout},crop:cropValues,multi};
}
function validateProject(data){
  if(!data||data.format!=="Carlo.Mes Plotter Studio"||data.version!==PROJECT_VERSION)throw Error("Progetto Carlo.Mes non riconosciuto.");
  const l=data.layout,c=data.crop;
  if(!l||![l.x,l.y,l.w].every(Number.isFinite)||l.w<=0||l.w>Math.hypot(W,H)||Math.abs(l.x)>W*4||Math.abs(l.y)>H*4||!ROTATIONS.includes(l.angle))throw Error("Posizione o dimensioni del progetto non valide.");
  if(!Array.isArray(c)||c.length!==4||!c.every(v=>Number.isFinite(v)&&v>=0&&v<=90)||c[0]+c[1]>95||c[2]+c[3]>95||typeof data.multi!=="boolean")throw Error("Impostazioni del progetto non valide.");
  if(typeof data.image!=="string"||data.image.length>PROJECT_LIMIT||!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=\r\n]+$/.test(data.image))throw Error("Immagine del progetto non valida.");
  return {layout:{x:l.x,y:l.y,w:l.w,angle:l.angle},crop:c.slice(),multi:data.multi,name:typeof data.name==="string"?data.name.slice(0,250):"Progetto"};
}
function dataBlob(url){const comma=url.indexOf(","),type=url.slice(5,comma).split(";")[0],bin=atob(url.slice(comma+1)),bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);return new Blob([bytes],{type})}
function saveAs(blob,name){const a=document.createElement("a"),u=URL.createObjectURL(blob);a.href=u;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),3000)}
async function saveProject(){
  if(!image||!sourceBlob||active||projectBusy)return;
  setProjectBusy(true);
  try{
    if(sourceBlob.size>PROJECT_LIMIT*.70)throw Error("Immagine troppo grande per il file progetto: usa un PNG/JPEG più leggero.");
    const data={format:"Carlo.Mes Plotter Studio",version:PROJECT_VERSION,name:$("fileName").textContent,...projectSettings(),image:await blobDataURL(sourceBlob)};
    validateProject(data);
    const name=($("fileName").textContent.replace(/\.[^.]+$/,"").replace(/[^\p{L}\p{N}_ -]/gu,"_").slice(0,80)||"Disegno")+".cmesplotter";
    saveAs(new Blob([JSON.stringify(data)],{type:"application/json"}),name);state("File progetto pronto per il download.");
  }catch(e){state(e.message)}finally{setProjectBusy(false)}
}
async function openProject(file){
  if(!file||active||projectBusy)return;
  setProjectBusy(true);
  try{
    if(file.size>PROJECT_LIMIT+4096)throw Error("File progetto troppo grande.");
    const data=JSON.parse(await file.text()),settings=validateProject(data),blob=dataBlob(data.image),im=await decodeImage(blob);
    imageLoad++;image=im;sourceBlob=blob;layout=settings.layout;drag=null;
    cropIds.forEach((id,i)=>{$(id).value=settings.crop[i]});
    multi=settings.multi;$("mono").classList.toggle("chosen",!multi);$("multi").classList.toggle("chosen",multi);
    $("fileName").textContent=settings.name;$("fileRow").hidden=false;$("rotOut").textContent=layout.angle+"°";
    invalidate();state("Progetto aperto. Conferma il disegno per rigenerare i tracciati.");
  }catch(e){state("Apertura progetto: "+e.message)}finally{setProjectBusy(false)}
}
$("openProject").onclick=()=>{$("projectFile").click()};
$("projectFile").onchange=()=>{openProject($("projectFile").files[0]);$("projectFile").value=""};
$("saveProject").onclick=saveProject;

// Ordinamento per colore: indice spaziale k-d sugli estremi, con
// ricerca del percorso più vicino ed eventuale inversione. Nessun
// punto disegnato viene alterato né viene unita una linea ad un'altra.
function travelDistance(group){
  let p=origin,d=0;
  for(const path of group){d+=Math.hypot(path.points[0].x-p.x,path.points[0].y-p.y);p=path.points[path.points.length-1]}
  return d+Math.hypot(p.x-origin.x,p.y-origin.y);
}
function reorderGroup(group){
  if(group.length<2)return group;
  const ends=[],leaves=Array.from({length:group.length},()=>[]);
  group.forEach((p,i)=>{ends.push({i,rev:false,p:p.points[0]},{i,rev:true,p:p.points[p.points.length-1]})});
  function build(items,depth=0,parent=null){
    if(!items.length)return null;
    const axis=depth%2?"y":"x";items.sort((a,b)=>a.p[axis]-b.p[axis]||a.i-b.i||Number(a.rev)-Number(b.rev));
    const m=Math.floor(items.length/2),node={e:items[m],axis,parent,alive:true,count:items.length,left:null,right:null};
    leaves[node.e.i].push(node);node.left=build(items.slice(0,m),depth+1,node);node.right=build(items.slice(m+1),depth+1,node);return node;
  }
  const root=build(ends),out=[];
  function remove(n){if(!n.alive)return;n.alive=false;for(let p=n;p;p=p.parent)p.count--}
  let here=origin;
  while(root.count){
    let best=null,dist=Infinity;
    function search(n){
      if(!n||!n.count)return;
      const delta=here[n.axis]-n.e.p[n.axis],d=(here.x-n.e.p.x)**2+(here.y-n.e.p.y)**2;
      if(n.alive&&(d<dist||(d===dist&&best&&(n.e.i<best.e.i||(n.e.i===best.e.i&&!n.e.rev&&best.e.rev))))){best=n;dist=d}
      search(delta<=0?n.left:n.right);if(delta*delta<=dist)search(delta<=0?n.right:n.left);
    }
    search(root);if(!best)break;
    const e=best.e,path=group[e.i];leaves[e.i].forEach(remove);
    const next=e.rev?{...path,points:path.points.slice().reverse()}:path;
    out.push(next);here=next.points[next.points.length-1];
  }
  return out.length===group.length&&travelDistance(out)<=travelDistance(group)+1e-8?out:group;
}
function optimizePaths(){
  let before=0,after=0,ordered=[];
  for(let k=0;k<colors.length;k++){
    const group=paths.filter(p=>p.color===k),opt=reorderGroup(group);
    before+=travelDistance(group);after+=travelDistance(opt);ordered.push(...opt);
  }
  paths=ordered;routeReduction=before>0?Math.max(0,100*(before-after)/before):0;estimateCache=null;
}
function clearLive(){
  liveOn=false;marker=null;penIsDown=false;liveCtx.clearRect(0,0,W*S,H*S);$("toolHead").hidden=true;$("liveLegend").hidden=true;
}
function showMarker(p,down=false){
  if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)){marker=null;$("toolHead").hidden=true;return}
  marker={x:clamp(p.x,0,W),y:clamp(p.y,0,H)};
  const e=$("toolHead");e.hidden=false;e.style.left=(marker.x/W*100)+"%";e.style.top=(marker.y/H*100)+"%";e.dataset.down=String(down);
}
function confirmedMarker(){
  if(!connected||!pos.home||!calibrated()||pos.x<0||pos.y<0||pos.x>cfg.x||pos.y>cfg.y){if(!demoMode)showMarker(null);return}
  showMarker({x:pos.x/cfg.x*W,y:H-pos.y/cfg.y*H},penIsDown);
}
function liveSegment(a,b,color){
  liveCtx.strokeStyle=colors[color];liveCtx.lineWidth=PEN_WIDTH*S;liveCtx.lineJoin="round";liveCtx.lineCap="round";
  liveCtx.beginPath();liveCtx.moveTo(a.x*S,a.y*S);liveCtx.lineTo(b.x*S,b.y*S);liveCtx.stroke();
}
function beginLive(drawing){
  clearLive();liveOn=drawing;showPaths=true;$("markerLabel").textContent=demoMode?"Posizione simulata":"Posizione confermata";$("liveLegend").hidden=!drawing;draw();
  if(demoMode)showMarker(origin);else confirmedMarker();
}
function formatDuration(seconds){
  if(!Number.isFinite(seconds))return "—";const s=Math.max(0,Math.ceil(seconds)),h=Math.floor(s/3600),m=Math.floor((s%3600)/60),r=s%60;
  return h?h+" h "+String(m).padStart(2,"0")+" min":m?m+" min "+String(r).padStart(2,"0")+" s":r+" s";
}
// Stima basata su passi e rampa del firmware, incluse le attese del
// servo e una piccola latenza USB. HOME e cambio penna esclusi.
function pointSteps(p,c){return {x:Math.round(clamp(p.x,0,W)/W*c.x),y:Math.round((H-clamp(p.y,0,H))/H*c.y)}}
function moveCost(a,b,draw,c){
  const p=pointSteps(a,c),q=pointSteps(b,c),n=Math.max(Math.abs(p.x-q.x),Math.abs(p.y-q.y)),m=Math.min(80,Math.floor(n/2));
  const ramp=(2*(m*80-m*(m-1)/2)+(n%2&&m<80?80-m:0))*0.000015;
  return .045+n*(draw ? .00105 : .00075)+ramp;
}
function makePlan(drawing,c){
  const steps=[];let last=origin,total=0;
  const add=(type,weight,extra={})=>{steps.push({type,weight,...extra});total+=weight};
  const go=(p,draw=false,color=-1)=>{add("move",moveCost(last,p,draw,c),{p,from:last,draw,color});last=p};
  const up=()=>add("up",.325),down=()=>add("down",.325);
  if(drawing){
    for(let k=0;k<colors.length;k++){
      const group=paths.filter(p=>p.color===k);if(!group.length)continue;
      up();go(origin);add("pen",0,{color:k});
      for(const path of group){go(path.points[0]);down();for(let i=1;i<path.points.length;i++)go(path.points[i],true,k);up()}
    }
  }else if(box){for(const [x,y] of [[box.minX,box.minY],[box.maxX,box.minY],[box.maxX,box.maxY],[box.minX,box.maxY],[box.minX,box.minY]])go({x,y})}
  up();go(origin);return {steps,total};
}
function newJob(plan,sim){
  return {plan,done:0,ratio:1,measured:0,actual:0,sim,phase:"Preparazione",color:-1,running:true,inFlight:null};
}
function updateJobDisplay(force=false){
  if(!job)return;
  const now=performance.now();if(!force&&now-(job.lastUpdate||0)<100)return;job.lastUpdate=now;
  const total=job.plan.total,percent=total?Math.min(job.success?100:99,Math.floor(100*job.done/total)):0;
  $("progress").value=percent;$("progressText").textContent=percent+"%"+(job.color>=0?" · penna "+(job.color+1)+"/"+colors.length:"");
  const part=job.inFlight&&!paused?Math.min(job.inFlight.weight*.95,(now-job.inFlight.start)/1000/job.ratio):0;
  const remaining=Math.max(0,total-job.done-part)*job.ratio;
  $("remaining").textContent=job.running?formatDuration(job.sim?remaining/job.simSpeed:remaining):job.success?"0 s":"—";
  $("jobPhase").hidden=false;$("jobPhase").textContent=(job.sim?"Simulazione · ":"")+(paused?(job.inFlight?"Pausa dopo il movimento":"In pausa"):job.phase);
}
function finishJob(success,phase){
  if(!job)return;clearInterval(jobTicker);jobTicker=null;job.running=false;job.success=success;job.inFlight=null;job.phase=phase;
  if(success){job.done=job.plan.total;if(job.drawing)repeatReady=true}
  updateJobDisplay(true);controls();
}

function controls(){
  const idle=!demoMode&&connected&&ready&&!active&&!pending&&!projectBusy, canMove=idle&&pos.home&&calibrated(), editingLocked=active||projectBusy;
  for(const id of ["home","readCfg","invX","invY"])$(id).disabled=!idle;
  for(const id of ["up","calMove","calSave","plus","minus"])$(id).disabled=!idle||!pos.home;
  for(const id of ["down","jogUp","jogDown","jogLeft","jogRight"])$(id).disabled=!canMove;
  $("physical").disabled=!idle||!calibrated()||!image;
  $("start").disabled=demoMode?editingLocked||!image:!idle||!calibrated()||!image;
  $("start").textContent=demoMode?"▷  Simula disegno":"▶  Avvia disegno";
  $("repeat").hidden=!repeatReady;$("repeat").disabled=$("start").disabled;
  $("openProject").disabled=editingLocked;$("saveProject").disabled=editingLocked||!image||!sourceBlob;
  $("stop").disabled=demoMode?!active:!connected||!ready;$("pause").disabled=!active||!job?.running||paused;$("resume").disabled=!active||!job?.running||!paused;
  for(const id of ["file","mono","multi","cropL","cropR","cropT","cropB","generate"])$(id).disabled=editingLocked;
  $("disconnect").disabled=(!connected&&!demoMode)||(demoMode&&active)||projectBusy;
  $("disconnect").textContent=demoMode?"Esci dalla demo":"Disconnetti";
  $("demo").disabled=opening||connected||active||!!pending;
  $("connect").disabled=opening;
  for(const id of ["jogStep","calAxis","calTarget"])$(id).disabled=demoMode||active;
  $("conn").dataset.demo=String(demoMode);
  for(const id of ["centerImage","fitImage","removeImage"])$(id).disabled=editingLocked||!image;
  $("generate").disabled=editingLocked||!image;
  $("virtual").disabled=editingLocked||!image;
  for(const a of ROTATIONS){const b=$("rot"+a);b.disabled=editingLocked||!image;b.classList.toggle("chosen",layout.angle===a);b.setAttribute("aria-pressed",String(layout.angle===a))}
  $("mono").setAttribute("aria-pressed",String(!multi));$("multi").setAttribute("aria-pressed",String(multi));
  $("conn").dataset.connected=String(!demoMode&&connected&&ready);
  $("calBadge").dataset.ready=String(!demoMode&&calibrated());
  const mode=demoMode?"demo":!ready||!connected?"offline":active?"busy":Date.now()<finishedUntil?"done":"idle";
  $("machineLight").dataset.mode=mode;
  $("machineLabel").textContent=mode==="demo"?"Modalità dimostrativa":mode==="offline"?"Scollegato":mode==="busy"?(paused?"In pausa":"Operazione in corso"):mode==="done"?"Disegno completato":"In attesa";

}
function updateMachine(){
  $("invX").checked=!!cfg.ix;$("invY").checked=!!cfg.iy;
  $("calValues").textContent="X: "+(cfg.x||"non calibrato")+" passi · Y: "+(cfg.y||"non calibrato")+" passi";
  $("calBadge").textContent=demoMode?"Demo":calibrated()?"Salvata":"Da fare";
  $("switches").textContent=demoMode?"Finecorsa non disponibili":"Finecorsa X: "+(pos.sx?"premuto":"libero")+" · Y: "+(pos.sy?"premuto":"libero");
  $("position").textContent=demoMode?"Nessun dispositivo collegato":pos.home?"X "+pos.x+" passi · Y "+pos.y+" passi":"Posizione sconosciuta — HOME";
  confirmedMarker();estimate();controls();
}
function parse(line){
  log("← "+line);
  let p=line.split(" ");
  if(p[0]==="CFG"&&p.length===5){cfg={x:+p[1],y:+p[2],ix:+p[3],iy:+p[4]};updateMachine()}
  if(p[0]==="POS"&&p.length===6){pos={x:+p[1],y:+p[2],home:p[3]==="1",sx:+p[4],sy:+p[5]};updateMachine()}
  if(pending){pending.lines.push(line);if(line==="ok"||line.startsWith("ERR")){const q=pending;pending=null;clearTimeout(q.timer);line==="ok"?q.resolve(q.lines):q.reject(Error(line));controls()}}
  else if(line.startsWith("ERR")){pos.home=false;abort=true;state(line);controls()}
}
async function raw(s){if(demoMode||!connected||!writer)throw Error("Arduino scollegato");await writer.write(new TextEncoder().encode(s))}
async function cmd(s,timeout=140000){
  if(demoMode||!connected||!writer)throw Error("Arduino scollegato");if(pending)throw Error("Comando già in corso");
  return new Promise((resolve,reject)=>{
    const q={resolve,reject,lines:[],timer:null};pending=q;
    q.timer=setTimeout(()=>{if(pending===q){pending=null;abort=true;pos.home=false;raw("!").catch(()=>{});reject(Error("Nessuna risposta: "+s));controls()}},timeout);
    log("→ "+s);controls();
    raw(s+"\n").catch(e=>{if(pending===q){pending=null;clearTimeout(q.timer);reject(e);controls()}});
  });
}
async function readLoop(r){
  let rx="",decoder=new TextDecoder();
  try{while(connected){const {value,done}=await r.read();if(done)break;rx+=decoder.decode(value,{stream:true});let i;while((i=rx.indexOf("\n"))>=0){const line=rx.slice(0,i).trim();rx=rx.slice(i+1);if(line)parse(line)}if(rx.length>5000)rx=""}}
  catch(e){log("Seriale: "+e.message)}
  finally{try{r.releaseLock()}catch(_){}if(connected){finishedUntil=0;connected=false;ready=false;abort=true;pos.home=false;penIsDown=false;showMarker(null);clearInterval(heartbeat);if(pending){const q=pending;pending=null;clearTimeout(q.timer);q.reject(Error("Connessione persa"))}state("Arduino scollegato. Ricollega e ripeti HOME.");$("conn").textContent="Scollegato";$("welcome").hidden=false;$("workspace").inert=true;controls()}}
}
async function closePort(){
  finishedUntil=0;
  clearInterval(heartbeat);abort=true;ready=false;
  if(connected){try{await raw("!")}catch(_){}}
  connected=false;pos.home=false;penIsDown=false;showMarker(null);
  if(pending){let q=pending;pending=null;clearTimeout(q.timer);q.reject(Error("Connessione chiusa"))}
  try{await reader?.cancel()}catch(_){}try{await readTask}catch(_){}
  try{writer?.releaseLock()}catch(_){}try{await port?.close()}catch(_){}
  port=reader=writer=null;$("conn").textContent="Non connesso";$("welcome").hidden=false;$("workspace").inert=true;controls();
}
$("connect").onclick=async()=>{
  if(demoMode||opening||active||projectBusy)return;opening=true;controls();$("welcomeError").textContent="";
  try{
    if(!navigator.serial)throw Error("Apri il sito HTTPS con Chrome o Edge su PC.");
    if(port)await closePort();
    port=await navigator.serial.requestPort();await port.open({baudRate:115200});reader=port.readable.getReader();writer=port.writable.getWriter();
    connected=true;abort=false;readTask=readLoop(reader);$("welcomeError").textContent="Verifica firmware…";
    await sleep(1800);
    const lines=await cmd("HELLO",4500);
    if(!lines.includes("CARLOMES_V3"))throw Error("Firmware non aggiornato. Scarica e carica il nuovo Plotter.ino.");
    ready=true;heartbeat=setInterval(()=>{if(connected)raw("~").catch(()=>{})},1000);
    $("welcome").hidden=true;$("workspace").inert=false;$("conn").textContent="USB collegata";
    state(calibrated()?"Arduino collegato. Verifica che la calibrazione corrisponda alle corse reali 200 × 280 mm.":"Arduino collegato. Calibra le corse prima di disegnare.");tone("connect");updateMachine();
  }catch(e){await closePort();$("welcomeError").textContent=e.name==="NotFoundError"?"Selezione annullata.":e.message}
  finally{opening=false;controls()}
};
$("demo").onclick=async()=>{
  if(opening||connected||ready||active||pending||projectBusy)return;
  opening=true;controls();
  try{
    // Se una porta precedente si è scollegata, libera le risorse prima della demo.
    if(port)await closePort();
    demoMode=true;ready=false;connected=false;finishedUntil=0;pos.home=false;
    cfg={x:0,y:0,ix:0,iy:0};pos={x:0,y:0,home:false,sx:0,sy:0};
    $("log").textContent="";$("welcomeError").textContent="";
    $("welcome").hidden=true;$("workspace").inert=false;$("conn").textContent="Modalità dimostrativa";
    state("Prova l’editor e simula il disegno. I movimenti fisici sono disattivati.");resetProgress();draw();updateMachine();
  }finally{opening=false;controls()}
};
$("disconnect").onclick=()=>{
  if(!demoMode)return closePort();
  if(active||projectBusy)return;
  demoMode=false;finishedUntil=0;ready=false;connected=false;pos.home=false;
  $("conn").textContent="Non connesso";$("welcome").hidden=false;$("workspace").inert=true;
  state("Collega Arduino.");resetProgress();draw();updateMachine();
};

async function exclusive(fn){if(demoMode||!ready||!connected||active||pending||projectBusy)return;finishedUntil=0;active=true;abort=false;controls();try{await fn()}catch(e){state(e.message);pos.home=false;penIsDown=false;showMarker(null);try{await raw("!")}catch(_){} }finally{active=false;paused=false;updateMachine()}}
function confirmedHome(){return confirm("Avviare HOME? Verifica collegamenti, direzioni e finecorsa. Tieni libera l’area della macchina.")}
async function doHome(){await cmd("HOME",300000);penIsDown=false;confirmedMarker();if(!pos.home)throw Error("HOME non confermata");state("HOME completata.");}
$("home").onclick=()=>{if(confirmedHome())exclusive(doHome)};
$("readCfg").onclick=()=>exclusive(async()=>{await cmd("STATUS");state("Configurazione letta.")});
for(const [id,axis] of [["invX","X"],["invY","Y"]])$(id).onchange=()=>{const v=$(id).checked?1:0;exclusive(async()=>{await cmd("DIR "+axis+" "+v);state("Direzione salvata. Esegui HOME e ricalibra l’asse.")})};
function testTarget(delta){let axis=$("calAxis").value,now=axis==="X"?pos.x:pos.y;return clamp(now+delta,0,60000)}
$("calAxis").onchange=()=>{$("calTarget").value=$("calAxis").value==="X"?pos.x:pos.y};
$("plus").onclick=()=>{$("calTarget").value=testTarget(100)};
$("minus").onclick=()=>{$("calTarget").value=testTarget(-100)};
$("calMove").onclick=()=>exclusive(async()=>{
  const axis=$("calAxis").value,n=Number($("calTarget").value),now=axis==="X"?pos.x:pos.y;
  if(!Number.isInteger(n)||n<0||n>60000||Math.abs(n-now)>1000){state("Inserisci una posizione entro 1000 passi dalla posizione attuale.");return}
  if(!confirm("Spostamento di prova: "+axis+" "+n+" passi. Controlla che l’asse abbia spazio libero."))return;
  await cmd("TEST "+axis+" "+n);state("Posizione di prova raggiunta.");
});
$("calSave").onclick=()=>exclusive(async()=>{
  const axis=$("calAxis").value,n=axis==="X"?pos.x:pos.y;
  if(n<100){state("Raggiungi prima la fine utile dell’asse.");return}
  if(!confirm("Salvare "+n+" passi come corsa utile "+axis+"?"))return;
  await cmd("UP");await cmd("CAL "+axis+" "+n);state("Corsa salvata nella memoria Arduino.");
});
$("up").onclick=()=>exclusive(async()=>{await cmd("UP");penIsDown=false;confirmedMarker()});$("down").onclick=()=>exclusive(async()=>{await cmd("DOWN");penIsDown=true;confirmedMarker()});
function stepPoint(p){return {x:Math.round(clamp(p.x,0,W)/W*cfg.x),y:Math.round((H-clamp(p.y,0,H))/H*cfg.y)}}
async function move(p,speed=0){const q=stepPoint(p);await cmd("MOVE "+q.x+" "+q.y+" "+speed)}
function jog(dx,dy){exclusive(async()=>{const mm=+$("jogStep").value;await cmd("UP");penIsDown=false;confirmedMarker();let x=clamp(pos.x+Math.round(dx*mm/W*cfg.x),0,cfg.x),y=clamp(pos.y+Math.round(dy*mm/H*cfg.y),0,cfg.y);await cmd("MOVE "+x+" "+y+" 0");state("Spostamento completato.")})}
for(const [id,x,y] of [["jogUp",0,1],["jogDown",0,-1],["jogLeft",-1,0],["jogRight",1,0]])$(id).onclick=()=>jog(x,y);
$("stop").onclick=async()=>{finishedUntil=0;abort=true;paused=false;penIsDown=false;if(demoMode){state("Simulazione interrotta.");controls();return}pos.home=false;showMarker(null);try{await raw("!");state("Arresto richiesto. Nuovo HOME necessario.")}catch(e){state(e.message)}controls()};
$("pause").onclick=()=>{paused=true;state("Pausa dopo il movimento corrente.");controls()};$("resume").onclick=()=>{paused=false;state("Ripresa.");controls()};
async function gate(){while(paused&&!abort)await sleep(100);if(abort||!connected)throw Error("Lavoro interrotto")}
function crop(){let l=+$("cropL").value/100,r=+$("cropR").value/100,t=+$("cropT").value/100,b=+$("cropB").value/100;if(l<0||r<0||t<0||b<0||l+r>.95||t+b>.95)throw Error("Ritaglio non valido");return {x:image.width*l,y:image.height*t,w:image.width*(1-l-r),h:image.height*(1-t-b)}}
function geom(){const c=crop();return {c,w:layout.w,h:layout.w*c.h/c.w,a:layout.angle*Math.PI/180,x:layout.x,y:layout.y}}
function transform(u,v,g){let x=(u-.5)*g.w,y=(v-.5)*g.h;return {x:g.x+x*Math.cos(g.a)-y*Math.sin(g.a),y:g.y+x*Math.sin(g.a)+y*Math.cos(g.a)}}
function draw(){
  ctx.setLineDash([]);ctx.fillStyle="white";ctx.fillRect(0,0,W*S,H*S);ctx.strokeStyle="#e5ebf3";ctx.lineWidth=3;
  for(let x=0;x<=W;x+=20){ctx.beginPath();ctx.moveTo(x*S,0);ctx.lineTo(x*S,H*S);ctx.stroke()}
  for(let y=0;y<=H;y+=20){ctx.beginPath();ctx.moveTo(0,y*S);ctx.lineTo(W*S,y*S);ctx.stroke()}
  if(image&&!showPaths){try{const g=geom();ctx.save();ctx.translate(g.x*S,g.y*S);ctx.rotate(g.a);ctx.drawImage(image,g.c.x,g.c.y,g.c.w,g.c.h,-g.w*S/2,-g.h*S/2,g.w*S,g.h*S);ctx.strokeStyle="#347ae3";ctx.setLineDash([12,8]);ctx.strokeRect(-g.w*S/2,-g.h*S/2,g.w*S,g.h*S);ctx.restore();const q=transform(1,1,g);ctx.fillStyle="#347ae3";ctx.fillRect(q.x*S-3.5*S,q.y*S-3.5*S,7*S,7*S)}catch(_){}}
  if(showPaths){ctx.globalAlpha=liveOn ? .19 : 1;ctx.lineWidth=PEN_WIDTH*S;ctx.lineJoin="round";ctx.lineCap="round";for(const p of paths){ctx.strokeStyle=colors[p.color];ctx.beginPath();p.points.forEach((q,i)=>i?ctx.lineTo(q.x*S,q.y*S):ctx.moveTo(q.x*S,q.y*S));ctx.stroke()}ctx.globalAlpha=1}
  liveCanvas.hidden=!liveOn||!showPaths;$("liveLegend").hidden=liveCanvas.hidden;
  if(box){ctx.strokeStyle="#19a18d";ctx.lineWidth=4.8;ctx.setLineDash([16,12]);ctx.strokeRect(box.minX*S,box.minY*S,(box.maxX-box.minX)*S,(box.maxY-box.minY)*S);ctx.setLineDash([])}
  updateEditor();
}
function updateEditor(){
  $("emptyCanvas").hidden=!!image;canvas.dataset.image=String(!!image);
  $("viewLabel").textContent=showPaths?(liveOn?"Avanzamento":"Tracciati"):"Originale";
  $("virtual").textContent=showPaths?"Mostra originale":"Mostra tracciati";
  $("virtual").setAttribute("aria-pressed",String(showPaths));
  const el=$("boundsStatus");el.dataset.outside="false";
  if(!image){$("dimensions").textContent="—";el.textContent="Nessuna immagine";return}
  try{
    const g=geom(),corners=[[0,0],[1,0],[1,1],[0,1]].map(([x,y])=>transform(x,y,g));
    const extW=Math.max(...corners.map(q=>q.x))-Math.min(...corners.map(q=>q.x)),extH=Math.max(...corners.map(q=>q.y))-Math.min(...corners.map(q=>q.y));
    $("dimensions").textContent=extW.toFixed(1)+" × "+extH.toFixed(1)+" mm";
    const outside=corners.some(q=>q.x<-.001||q.y<-.001||q.x>W+.001||q.y>H+.001);
    el.dataset.outside=String(outside&&!box);
    el.textContent=box?"Tracciati pronti":outside?"Immagine oltre il piano":"Immagine da confermare";
  }catch(_){$("dimensions").textContent="—";el.textContent="Ritaglio non valido";el.dataset.outside="true"}
}
function resetProgress(){if(!active){clearInterval(jobTicker);jobTicker=null;job=null;clearLive();$("progress").value=0;$("progressText").textContent="0%";$("remaining").textContent="—";$("jobPhase").hidden=true}}

function invalidate(){paths=[];colors=[];penIds=[];box=null;showPaths=false;repeatReady=false;routeReduction=0;estimateCache=null;resetProgress();$("palette").replaceChildren();$("info").textContent=image?"Posiziona il disegno, poi fai la preview o conferma.":"Carica un'immagine.";estimate();draw();if(connected)confirmedMarker();controls()}
function loadImage(f){
  if(!f||active||projectBusy)return;
  if(!/\.(png|jpe?g)$/i.test(f.name)&&!["image/png","image/jpeg"].includes(f.type)){state("Scegli un file PNG o JPEG.");return}
  const ticket=++imageLoad,u=URL.createObjectURL(f),im=new Image;
  im.onload=()=>{
    URL.revokeObjectURL(u);if(ticket!==imageLoad||active||projectBusy)return;
    image=im;sourceBlob=f.type==="image/png"||f.type==="image/jpeg"?f:new Blob([f],{type:/\.png$/i.test(f.name)?"image/png":"image/jpeg"});layout={x:W/2,y:H/2,w:Math.min(W-20,(H-20)*im.width/im.height),angle:0};
    $("fileName").textContent=f.name;$("fileRow").hidden=false;
    $("rotOut").textContent="0°";
    for(const id of ["cropL","cropR","cropT","cropB"])$(id).value=0;
    state("Immagine caricata.");invalidate();
  };
  im.onerror=()=>{URL.revokeObjectURL(u);if(ticket===imageLoad)state("Immagine non leggibile")};im.src=u;
}
$("file").onchange=()=>{loadImage($("file").files[0]);$("file").value=""};
const dropzone=$("dropzone");
dropzone.addEventListener("dragover",e=>{e.preventDefault();if(!active)dropzone.classList.add("drag-over")});
dropzone.addEventListener("dragleave",()=>dropzone.classList.remove("drag-over"));
dropzone.addEventListener("drop",e=>{e.preventDefault();dropzone.classList.remove("drag-over");loadImage(e.dataTransfer.files[0])});
$("removeImage").onclick=()=>{if(active||projectBusy)return;imageLoad++;image=null;sourceBlob=null;drag=null;$("file").value="";$("fileRow").hidden=true;invalidate();state("Immagine rimossa.")};
$("centerImage").onclick=()=>{if(image&&!active){layout.x=W/2;layout.y=H/2;invalidate()}};
$("fitImage").onclick=()=>{if(!image||active)return;try{
  const g=geom(),r=g.h/g.w,cs=Math.abs(Math.cos(g.a)),sn=Math.abs(Math.sin(g.a));
  layout.w=Math.min((W-2*FIT_MARGIN)/(cs+r*sn),(H-2*FIT_MARGIN)/(sn+r*cs));layout.x=W/2;layout.y=H/2;invalidate();
}catch(e){state(e.message)}};
for(const a of ROTATIONS)$("rot"+a).onclick=()=>{if(image&&!active&&layout.angle!==a){layout.angle=a;$("rotOut").textContent=a+"°";invalidate()}};
$("copyLog").onclick=async()=>{try{await navigator.clipboard.writeText($("log").textContent);$("copyLog").textContent="Copiato";setTimeout(()=>$("copyLog").textContent="Copia registro",1600)}catch(_){state("Copia non disponibile: seleziona il testo del registro.")}};
function setMulti(v){multi=v;$("mono").classList.toggle("chosen",!v);$("multi").classList.toggle("chosen",v);invalidate()}
$("mono").onclick=()=>setMulti(false);$("multi").onclick=()=>setMulti(true);
for(const id of ["cropL","cropR","cropT","cropB"])$(id).oninput=()=>{invalidate()};
function pointer(e){const r=canvas.getBoundingClientRect();return {x:(e.clientX-r.left)*W/r.width,y:(e.clientY-r.top)*H/r.height}}
canvas.onpointerdown=e=>{if(!image||active||projectBusy||e.button!==0)return;try{
  const p=pointer(e),g=geom(),h=transform(1,1,g),dx=p.x-g.x,dy=p.y-g.y;
  const lx=dx*Math.cos(g.a)+dy*Math.sin(g.a),ly=-dx*Math.sin(g.a)+dy*Math.cos(g.a);
  const resize=Math.hypot(p.x-h.x,p.y-h.y)<12;
  if(!resize&&(Math.abs(lx)>g.w/2||Math.abs(ly)>g.h/2))return;
  drag={p,layout:{...layout},g,resize};canvas.dataset.dragging="true";canvas.setPointerCapture(e.pointerId)
}catch(_){}};
canvas.onpointermove=e=>{let p=pointer(e);$("cursorPos").textContent=clamp(p.x,0,W).toFixed(0)+" · "+(H-clamp(p.y,0,H)).toFixed(0)+" mm";if(!drag||active||projectBusy)return;if(drag.resize){let g=drag.g,dx=p.x-g.x,dy=p.y-g.y,localX=dx*Math.cos(g.a)+dy*Math.sin(g.a),localY=-dx*Math.sin(g.a)+dy*Math.cos(g.a);let ratio=(localX*g.w/2+localY*g.h/2)/(g.w*g.w/4+g.h*g.h/4);layout.w=clamp(g.w*ratio,1,Math.hypot(W,H))}else{layout.x=drag.layout.x+p.x-drag.p.x;layout.y=drag.layout.y+p.y-drag.p.y}invalidate()};
canvas.onpointerup=canvas.onpointercancel=()=>{drag=null;canvas.dataset.dragging="false"};
canvas.onpointerleave=()=>{$("cursorPos").textContent="—"};
// Conversione percettiva CIELAB (sRGB / D65). I colori a bassa cromaticità
// vengono interpretati come nero, evitando più penne grigie o appena colorate.
const lin=Array.from({length:256},(_,i)=>{const v=i/255;return v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4)});
function rgbLab(r,g,b){
  const rr=lin[r],gg=lin[g],bb=lin[b],f=v=>v>.008856?Math.cbrt(v):7.787*v+16/116;
  const x=f((.4124564*rr+.3575761*gg+.1804375*bb)/.95047);
  const y=f(.2126729*rr+.7151522*gg+.0721750*bb);
  const z=f((.0193339*rr+.1191920*gg+.9503041*bb)/1.08883);
  return [116*y-16,500*(x-y),200*(y-z)];
}
const penRGB=PENS.map(p=>[parseInt(p.hex.slice(1,3),16),parseInt(p.hex.slice(3,5),16),parseInt(p.hex.slice(5,7),16)]);
const PEN_LAB=penRGB.map(rgb=>rgbLab(...rgb));
function rgbHue(r,g,b){
  const max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min;if(!d)return 0;
  let h=max===r?(g-b)/d:max===g?(b-r)/d+2:(r-g)/d+4;
  return (h*60+360)%360;
}
const PEN_HUE=penRGB.map(rgb=>rgbHue(...rgb));
// Famiglie di tinta: un blu molto saturo non è viola; un verde lime
// rimane verde quando il limite di quattro penne richiede un accorpamento.
function hueFamily(h){return h<15||h>=345?"red":h<47?"orange":h<66?"yellow":h<177?"green":h<254?"blue":h<315?"violet":"pink"}
const PEN_FAMILY=["neutral","blue","blue","green","green","green","yellow","orange","pink","violet","red","orange"];
function nearestPen(lab,choices,hue){
  let best=choices[0],distance=Infinity;
  const family=hueFamily(hue),matching=choices.filter(id=>PEN_FAMILY[id]===family);
  // Scegli una tonalità nella stessa famiglia se è disponibile. Il nero
  // resta un candidato per ombre realmente scure.
  const candidates=matching.length?matching:choices;
  for(const id of candidates){
    const p=PEN_LAB[id],de=(lab[0]-p[0])**2+(lab[1]-p[1])**2+(lab[2]-p[2])**2;
    const dh=Math.abs(hue-PEN_HUE[id]),deltaHue=Math.min(dh,360-dh);
    const d=.28*de+(id===0?(lab[0]<18?500:10000):1.2*deltaHue**2);
    if(d<distance){distance=d;best=id}
  }
  return best;
}
function classifyPixels(data,multicolor){
  const n=data.length/4, assigned=new Int8Array(n);assigned.fill(-1);
  // Cache cromatica: evita milioni di conversioni Lab uguali su immagini grandi.
  // Le tonalità vicine al bianco non sono inchiostro.
  const keyOf=(r,g,b)=>((r>>2)<<12)|((g>>2)<<6)|(b>>2);
  const cache=new Int8Array(1<<18);cache.fill(-2);
  const all=PENS.map((_,i)=>i),votes=new Float64Array(PENS.length);
  const full=(r,g,b)=>{
    const lab=rgbLab(r,g,b),spread=Math.max(r,g,b)-Math.min(r,g,b);
    // I bordi antialias chiari dei colori mantengono la tinta, invece
    // di generare un falso pennarello nero sulla carta bianca.
    if(spread<=16 || Math.hypot(lab[1],lab[2])<10)return 0;
    return nearestPen(lab,all.slice(1),rgbHue(r,g,b));
  };
  let ink=0,chromatic=0;
  for(let i=0;i<n;i++){
    const r=data[i*4],g=data[i*4+1],b=data[i*4+2],min=Math.min(r,g,b),max=Math.max(r,g,b);
    if(min>=235 || (min>=225&&max-min<=22))continue;
    ink++;
    if(!multicolor){assigned[i]=0;continue}
    const k=keyOf(r,g,b);
    let id=cache[k];if(id===-2){id=full(r,g,b);cache[k]=id}
    assigned[i]=id;
    const spread=max-min;
    // Le tinte sature e il nero davvero scuro contano molto più delle
    // variazioni deboli di antialiasing o della compressione JPEG.
    const weight=id===0?clamp((200-max)/100,0,1):clamp(spread/90,0,1);
    votes[id]+=weight;
    if(id!==0&&spread>=36)chromatic++;
  }
  if(!ink)throw Error("Nessun segno trovato.");
  if(!multicolor||chromatic/ink<.002){for(let i=0;i<n;i++)if(assigned[i]>=0)assigned[i]=0;return {selected:[0],ids:assigned}}
  // Non si riempiono artificialmente quattro posti. Seleziona unicamente
  // tinte con una presenza significativa (niente colori dei bordi).
  const sum=votes.reduce((a,b)=>a+b,0),strongest=Math.max(...votes);
  const threshold=Math.max(2,sum*.004,strongest*.009);
  let selected=all.filter(id=>votes[id]>=threshold).sort((a,b)=>votes[b]-votes[a]||a-b).slice(0,4);
  if(!selected.length)selected=[all.reduce((a,b)=>votes[a]>=votes[b]?a:b)];
  selected.sort((a,b)=>a-b);
  const index=new Map(selected.map((id,i)=>[id,i]));
  const remap=new Int8Array(1<<18);remap.fill(-1);
  for(let i=0;i<n;i++)if(assigned[i]>=0){
    const id=assigned[i];
    if(index.has(id)){assigned[i]=index.get(id);continue}
    const r=data[i*4],g=data[i*4+1],b=data[i*4+2],k=keyOf(r,g,b);
    let j=remap[k];
    if(j<0){
      const lab=rgbLab(r,g,b),h=rgbHue(r,g,b);
      // Toni quasi neutri residui: se il nero non fa parte della palette,
      // non trasformare la carta o i bordi chiari in puntini colorati.
      if(id===0&&Math.max(r,g,b)>210){assigned[i]=-1;continue}
      j=index.get(nearestPen(lab,selected,h));remap[k]=j;
    }
    assigned[i]=j;
  }
  return {selected,ids:assigned};
}
function renderPalette(){
  $("palette").replaceChildren();
  penIds.forEach((id)=>{
    const row=document.createElement("div");row.className="pen-swatch";
    const dot=document.createElement("span");dot.className="pen-dot";dot.style.background=PENS[id].hex;dot.setAttribute("aria-hidden","true");
    const name=document.createElement("span");name.className="pen-name";name.textContent=PENS[id].name;
    row.append(dot,name);$("palette").append(row);
  });
}
// Semplificazione geometrica con errore massimo espresso in millimetri.
function simplifyLine(points,tolerance){
  if(points.length<=2)return points;
  const keep=new Uint8Array(points.length);keep[0]=keep[points.length-1]=1;
  const todo=[[0,points.length-1]],limit=tolerance*tolerance;
  while(todo.length){
    const [a,b]=todo.pop(),p=points[a],q=points[b],dx=q[0]-p[0],dy=q[1]-p[1],den=dx*dx+dy*dy;
    let best=limit,at=-1;
    for(let i=a+1;i<b;i++){
      const r=points[i],t=den?clamp(((r[0]-p[0])*dx+(r[1]-p[1])*dy)/den,0,1):0;
      const d=(r[0]-p[0]-t*dx)**2+(r[1]-p[1]-t*dy)**2;
      if(d>best){best=d;at=i}
    }
    if(at!==-1){keep[at]=1;todo.push([a,at],[at,b])}
  }
  return points.filter((_,i)=>keep[i]);
}
function simplifyClosed(points,tolerance){
  if(points.length<=5)return points;
  let far=1,d=-1;
  for(let i=1;i<points.length-1;i++){
    const v=(points[i][0]-points[0][0])**2+(points[i][1]-points[0][1])**2;
    if(v>d){d=v;far=i}
  }
  const short=simplifyLine(points.slice(0,far+1),tolerance).concat(simplifyLine(points.slice(far),tolerance).slice(1));
  return short.length>=4?short:points;
}
// Compensazione del tratto: le traiettorie sono al centro della punta,
// non sul bordo esterno dell'inchiostro. Una fascia di 0,25 mm viene
// riservata alla larghezza della penna; i dettagli troppo sottili per
// avere un interno conservano una traiettoria centrale (scheletrizzazione).
function prepareMask(ids,N,M,color,width,height){
  const stride=N+2,size=stride*(M+2),mask=new Uint8Array(size),dist=new Uint16Array(size);
  const level=Math.round(10*(.5+(PEN_WIDTH/2-.05)*Math.min(N/width,M/height)));
  for(let y=0;y<M;y++)for(let x=0;x<N;x++)if(ids[y*N+x]===color){const i=(y+1)*stride+x+1;mask[i]=1;dist[i]=30000}
  for(let y=1;y<=M;y++)for(let x=1;x<=N;x++){
    const i=y*stride+x;if(!mask[i])continue;
    dist[i]=Math.min(dist[i],dist[i-1]+10,dist[i-stride]+10,dist[i-stride-1]+14,dist[i-stride+1]+14);
  }
  for(let y=M;y>=1;y--)for(let x=N;x>=1;x--){
    const i=y*stride+x;if(!mask[i])continue;
    dist[i]=Math.min(dist[i],dist[i+1]+10,dist[i+stride]+10,dist[i+stride-1]+14,dist[i+stride+1]+14);
  }
  // Assottigliamento locale con i nuclei spessi protetti. La lista è
  // limitata ai pixel esterni al nucleo: anche le aree piene restano veloci.
  const thin=new Uint8Array(mask),eligible=[];
  for(let i=0;i<size;i++)if(mask[i]&&dist[i]<level)eligible.push(i);
  const offsets=[-stride,-stride+1,1,stride+1,stride,stride-1,-1,-stride-1];
  let changed=true;
  while(changed){
    changed=false;
    for(let pass=0;pass<2;pass++){
      const remove=[];
      for(const i of eligible){
        if(!thin[i])continue;
        const p=offsets.map(o=>thin[i+o]),b=p.reduce((a,v)=>a+v,0);if(b<2||b>6)continue;
        let a=0;for(let j=0;j<8;j++)if(!p[j]&&p[(j+1)%8])a++;
        if(a!==1)continue;
        if(pass===0?(p[0]&&p[2]&&p[4])||(p[2]&&p[4]&&p[6]):(p[0]&&p[2]&&p[6])||(p[0]&&p[4]&&p[6]))continue;
        remove.push(i);
      }
      for(const i of remove)thin[i]=0;
      if(remove.length)changed=true;
    }
  }
  // Solo i rami che non hanno un nucleo disegnabile diventano linee
  // centrali. Le parti già riempite non vengono percorse nuovamente.
  const skel=new Uint8Array(size),nodes=[];
  for(const i of eligible)if(thin[i]){skel[i]=1;nodes.push(i)}
  const adj=new Map();
  for(const i of nodes){
    const neighbors=[];
    for(let k=0;k<8;k++){
      const j=i+offsets[k];if(!skel[j])continue;
      if(k%2&&(skel[i+offsets[(k+7)%8]]||skel[i+offsets[(k+1)%8]]))continue;
      neighbors.push(j);
    }
    adj.set(i,neighbors);
  }
  const done=new Uint8Array(size),point=i=>[(i%stride-.5)/N*width,(Math.floor(i/stride)-.5)/M*height],lines=[];
  function used(i,j){const k=offsets.indexOf(j-i);return k<0||!!(done[i]&(1<<k))}
  function visit(i,j){const k=offsets.indexOf(j-i);done[i]|=1<<k;done[j]|=1<<((k+4)%8)}
  function follow(start,next){
    const chain=[point(start)];let a=start,b=next;
    while(!used(a,b)){
      visit(a,b);chain.push(point(b));
      const neighbors=adj.get(b);if(b===start||neighbors.length!==2)break;
      const c=neighbors[0]===a?neighbors[1]:neighbors[0];a=b;b=c;
    }
    if(chain.length>1)lines.push(simplifyLine(chain,.075));
  }
  for(const i of nodes){
    const list=adj.get(i);
    if(!list.length){
      // Un punto isolato accanto a un nucleo è già coperto dalla punta.
      if(offsets.some(o=>dist[i+o]>=level))continue;
      // Ignora un singolo pixel spurio del JPEG; conserva piccoli segni reali.
      if(!offsets.some(o=>mask[i+o]))continue;
      const p=point(i);lines.push([p,[clamp(p[0]+.025,0,width),p[1]]]);
    }else if(list.length!==2)for(const j of list)if(!used(i,j))follow(i,j);
  }
  for(const i of nodes)for(const j of adj.get(i))if(!used(i,j))follow(i,j);
  return {field:dist,level,lines};
}
// Marching squares sul campo di distanza: interpolazione subpixel
// del bordo interno, poi semplificazione in millimetri.
function traceContours(field,N,M,level,width,height){
  const stride=N+2,adj=new Map();
  function link(a,b){
    if(!adj.has(a))adj.set(a,[]);if(!adj.has(b))adj.set(b,[]);
    adj.get(a).push(b);adj.get(b).push(a);
  }
  for(let y=0;y<=M;y++)for(let x=0;x<=N;x++){
    const i=y*stride+x,a=field[i],b=field[i+1],c=field[i+stride+1],d=field[i+stride];
    const bits=(a>=level?1:0)|(b>=level?2:0)|(c>=level?4:0)|(d>=level?8:0);
    if(!bits||bits===15)continue;
    const e=[2*i,2*(i+1)+1,2*(i+stride),2*i+1];
    // Gli incroci ambigui vengono decisi dal valore al centro.
    if(bits===5||bits===10){
      const center=(a+b+c+d)/4>=level;
      if((bits===5&&center)||(bits===10&&!center)){link(e[0],e[1]);link(e[2],e[3])}
      else{link(e[0],e[3]);link(e[1],e[2])}
    }else{
      const v=[a,b,c,d],cross=[];
      for(let j=0;j<4;j++)if((v[j]>=level)!==(v[(j+1)%4]>=level))cross.push(e[j]);
      if(cross.length===2)link(cross[0],cross[1]);
    }
  }
  const point=e=>{
    const i=Math.floor(e/2),vertical=e%2,x=i%stride,y=Math.floor(i/stride);
    const va=field[i],vb=field[i+(vertical?stride:1)],t=va===vb?.5:clamp((level-va)/(vb-va),0,1);
    return [clamp((x-.5+(vertical?0:t))/N*width,0,width),clamp((y-.5+(vertical?t:0))/M*height,0,height)];
  };
  const loops=[];
  function del(a,b){const list=adj.get(a);if(!list)return;const j=list.indexOf(b);if(j>=0)list.splice(j,1);if(!list.length)adj.delete(a)}
  while(adj.size){
    const start=adj.keys().next().value,chain=[point(start)];let k=start,closed=false;
    do{
      const next=adj.get(k)?.[0];if(next===undefined)break;
      del(k,next);del(next,k);chain.push(point(next));k=next;
      if(k===start){closed=true;break}
    }while(adj.has(k));
    if(closed&&chain.length>=4){
      const line=simplifyClosed(chain,.065);
      loops.push(line);
    }
  }
  return loops;
}
// Riempimento attraverso gli stessi contorni interpolati: righe continue,
// con passo <= 0,30 mm, senza prelevare estremi da una griglia grossolana.
function hatchContours(loops,height){
  const rows=Math.max(1,Math.ceil(height/FILL_PITCH)),pitch=height/rows;
  const crossings=Array.from({length:rows},()=>[]);
  for(const loop of loops)for(let k=1;k<loop.length;k++){
    let a=loop[k-1],b=loop[k];if(a[1]===b[1])continue;if(a[1]>b[1])[a,b]=[b,a];
    let j0=Math.max(0,Math.ceil(a[1]/pitch-.5)),j1=Math.min(rows,Math.ceil(b[1]/pitch-.5));
    for(let j=j0;j<j1;j++){
      const y=(j+.5)*pitch;crossings[j].push(a[0]+(b[0]-a[0])*(y-a[1])/(b[1]-a[1]));
    }
  }
  let previous=[],result=[];
  for(let j=0;j<rows;j++){
    const y=(j+.5)*pitch,xs=crossings[j].sort((a,b)=>a-b),next=[];
    let cursor=0;
    for(let i=0;i+1<xs.length;i+=2){
      const l=xs[i],r=xs[i+1];if(r-l<.025)continue;
      while(cursor<previous.length&&previous[cursor].r<l)cursor++;
      let match=null;
      for(let k=cursor;k<previous.length&&previous[k].l<=r;k++){
        const p=previous[k];
        if(!p.used&&Math.abs(l-p.l)<=.45&&Math.abs(r-p.r)<=.45&&Math.min(r,p.r)>Math.max(l,p.l)){match=p;break}
      }
      if(match){
        match.used=true;
        const forward=!match.forward;match.chain.push([forward?l:r,y],[forward?r:l,y]);
        next.push({l,r,forward,chain:match.chain,used:false});
      }else{
        const forward=j%2===0;
        next.push({l,r,forward,chain:[[forward?l:r,y],[forward?r:l,y]],used:false});
      }
    }
    for(const p of previous)if(!p.used)result.push(p.chain);
    previous=next;
  }
  for(const p of previous)result.push(p.chain);
  return result;
}
function analyze(reveal=true){
  if(!image)throw Error("Carica un'immagine.");const g=geom();
  const corners=[[0,0],[1,0],[1,1],[0,1]].map(([x,y])=>transform(x,y,g));
  if(![g.w,g.h,g.x,g.y].every(Number.isFinite)||g.w<=0||g.h<=0||corners.some(q=>q.x<-.001||q.y<-.001||q.x>W+.001||q.y>H+.001))throw Error("Immagine fuori area utile (200 × 280 mm): riduci o sposta.");
  const N=Math.max(8,Math.ceil(g.w*7)),M=Math.max(8,Math.ceil(g.h*7)),off=document.createElement("canvas");off.width=N;off.height=M;const c=off.getContext("2d",{willReadFrequently:true});
  c.fillStyle="white";c.fillRect(0,0,N,M);c.imageSmoothingEnabled=true;c.imageSmoothingQuality="high";c.drawImage(image,g.c.x,g.c.y,g.c.w,g.c.h,0,0,N,M);
  const {selected,ids}=classifyPixels(c.getImageData(0,0,N,M).data,multi);
  paths=[];box=null;penIds=[];colors=[];
  for(let i=0;i<selected.length;i++){
    const {field,level,lines}=prepareMask(ids,N,M,i,g.w,g.h);
    const loops=traceContours(field,N,M,level,g.w,g.h);
    if(!loops.length&&!lines.length)continue;
    const color=colors.length;penIds.push(selected[i]);colors.push(PENS[selected[i]].hex);
    const add=coords=>{
      const points=coords.map(([x,y])=>transform(x/g.w,y/g.h,g));
      if(points.length>1)paths.push({color,points});
    };
    loops.forEach(add);
    lines.forEach(add);
    hatchContours(loops,g.h).forEach(add);
  }
  if(!paths.length)throw Error("Nessun tracciato.");
  let b={minX:Infinity,minY:Infinity,maxX:-Infinity,maxY:-Infinity};
  for(const p of paths)for(const q of p.points){b.minX=Math.min(b.minX,q.x);b.maxX=Math.max(b.maxX,q.x);b.minY=Math.min(b.minY,q.y);b.maxY=Math.max(b.maxY,q.y)}
  if(b.minX<-.001||b.minY<-.001||b.maxX>W+.001||b.maxY>H+.001){invalidate();throw Error("Disegno fuori area: riduci o sposta l'immagine.")}
  box={minX:clamp(b.minX-PEN_WIDTH/2,0,W),minY:clamp(b.minY-PEN_WIDTH/2,0,H),maxX:clamp(b.maxX+PEN_WIDTH/2,0,W),maxY:clamp(b.maxY+PEN_WIDTH/2,0,H)};showPaths=reveal;
  optimizePaths();renderPalette();
  $("info").textContent=paths.length+" percorsi · "+colors.length+" "+(colors.length===1?"penna":"penne");estimate();draw();controls();state("Disegno pronto.");
}
function ensurePaths(reveal=false){
  if(!paths.length||!box)analyze(reveal);
  else if(reveal){showPaths=true;draw();controls()}
}
$("generate").onclick=()=>{try{ensurePaths(true)}catch(e){state(e.message)}};
$("virtual").onclick=()=>{try{if(!paths.length||!box)ensurePaths(true);else{showPaths=!showPaths;draw()}}catch(e){state(e.message)}};
function estimate(){
  $("routeSavings").hidden=!paths.length;
  if(paths.length)$("routeSavings").textContent=routeReduction>=.5?"Distanza a penna alta ridotta del "+Math.round(routeReduction)+"%":"Nessuna riduzione stimata della distanza a penna alta";
  if(!paths.length||!calibrated()){
    $("estimate").textContent=paths.length?(demoMode?"Disponibile con Arduino":"Calibra gli assi"):"—";$("estimateNote").hidden=true;return;
  }
  if(!estimateCache||estimateCache.paths!==paths||estimateCache.x!==cfg.x||estimateCache.y!==cfg.y){
    // Non rigenerare il piano a ogni POS: i tracciati possono superare
    // decine di migliaia di movimenti.
    estimateCache={paths,x:cfg.x,y:cfg.y,seconds:makePlan(true,cfg).total};
  }
  $("estimate").textContent="~ "+formatDuration(estimateCache.seconds);$("estimateNote").hidden=false;
}
async function penPrompt(k){
  tone("change");const d=$("penDialog");$("penLabel").textContent="Inserisci il pennarello "+PENS[penIds[k]].name+" ("+(k+1)+" di "+colors.length+")";$("penColor").style.background=colors[k];
  d.returnValue="cancel";d.showModal();
  return new Promise(resolve=>{let timer=setInterval(()=>{if((abort||!connected)&&d.open)d.close("cancel")},100);d.addEventListener("close",()=>{clearInterval(timer);resolve(d.returnValue==="continue")},{once:true})});
}
function startJob(plan,drawing,sim){
  job=newJob(plan,sim);job.drawing=drawing;job.simSpeed=sim?Math.max(1,plan.total/Math.min(22,Math.max(4,plan.total))):1;
  job.phase=sim?"Simulazione accelerata, nessun comando USB":"HOME · stima escluso homing";
  beginLive(drawing);clearInterval(jobTicker);jobTicker=setInterval(()=>updateJobDisplay(true),200);updateJobDisplay(true);
}
function quantizedPoint(p){const q=stepPoint(p);return {x:q.x/cfg.x*W,y:H-q.y/cfg.y*H}}
async function executePhysical(plan,drawing){
  startJob(plan,drawing,false);
  let ok=false;
  try{
    await doHome();await gate();await cmd("UP");penIsDown=false;confirmedMarker();await gate();await cmd("LED RUN");
    job.phase=drawing?"Disegno in corso":"Preview · penna sollevata";
    state(drawing?"Disegno in corso.":"Preview del perimetro con penna sollevata.");
    for(const s of plan.steps){
      await gate();
      if(s.type==="pen"){
        job.color=s.color;job.phase="Cambio pennarello · tempo in attesa escluso";updateJobDisplay(true);
        if(!await penPrompt(s.color))throw Error("Cambio penna annullato");
        await gate();job.phase="Disegno in corso";state("Disegno · "+PENS[penIds[s.color]].name);updateJobDisplay(true);continue;
      }
      const start=performance.now();job.inFlight={start,weight:s.weight};
      if(s.type==="move"){
        await move(s.p,s.draw?1:0);
        // Il firmware conferma POS e ok; non segniamo tratti ancora in coda.
        if(abort||!connected)throw Error("Lavoro interrotto");
        if(s.draw)liveSegment(quantizedPoint(s.from),quantizedPoint(s.p),s.color);
      }else if(s.type==="up"){await cmd("UP");penIsDown=false;confirmedMarker()}
      else if(s.type==="down"){await cmd("DOWN");penIsDown=true;confirmedMarker()}
      if(abort||!connected)throw Error("Lavoro interrotto");
      job.actual+=(performance.now()-start)/1000;job.measured+=s.weight;
      if(job.measured>1)job.ratio=clamp(job.actual/job.measured,.35,5);
      job.done+=s.weight;job.inFlight=null;updateJobDisplay();
    }
    await gate();await cmd(drawing?"LED DONE":"LED IDLE");if(abort||!connected)throw Error("Lavoro interrotto");
    ok=true;state(drawing?"Disegno completato!":"Preview completata. Se la posizione è corretta, premi Avvia disegno.");
    if(drawing){finishedUntil=Date.now()+30000;clearTimeout(finishTimer);finishTimer=setTimeout(controls,30020);tone("done");celebrate()}
  }finally{if(!ok){penIsDown=false;showMarker(null)}finishJob(ok,ok?(drawing?"Disegno completato":"Preview completata"):"Lavoro interrotto")}
}
async function simulateDrawing(){
  if(!demoMode||active||projectBusy||!image)return;
  try{ensurePaths(true)}catch(e){state(e.message);return}
  // I passi ipotetici servono SOLO a dare pesi relativi alla simulazione,
  // non vengono mostrati come calibrazione o trasmessi ad Arduino.
  const plan=makePlan(true,{x:W*80,y:H*80});active=true;paused=false;abort=false;finishedUntil=0;startJob(plan,true,true);controls();
  let i=0,budget=0,last=performance.now(),ok=false;
  try{
    state("Simulazione accelerata. Nessun movimento fisico.");
    while(i<plan.steps.length){
      if(abort||!demoMode)throw Error("Simulazione interrotta.");
      if(paused){await sleep(50);last=performance.now();continue}
      const now=performance.now();budget+=(now-last)/1000*job.simSpeed;last=now;
      let batch=0;
      while(i<plan.steps.length&&batch++<1800&&plan.steps[i].weight<=budget){
        const s=plan.steps[i++];budget-=s.weight;
        if(s.type==="pen"){job.color=s.color;state("Simulazione · "+PENS[penIds[s.color]].name);tone("change")}
        if(s.type==="up")penIsDown=false;
        if(s.type==="down")penIsDown=true;
        if(s.type==="move"){if(s.draw)liveSegment(s.from,s.p,s.color);showMarker(s.p,penIsDown)}
        else if(marker)showMarker(marker,penIsDown);
        job.done+=s.weight;
      }
      updateJobDisplay();if(i<plan.steps.length)await sleep(16);
    }
    ok=true;state("Simulazione completata.");tone("done");
  }catch(e){state(e.message)}
  finally{active=false;paused=false;penIsDown=false;if(marker)showMarker(marker);finishJob(ok,ok?"Simulazione completata":"Simulazione interrotta");controls()}
}
async function run(drawing){
  if(demoMode){if(drawing)return simulateDrawing();return}
  if(!connected||!image||!calibrated()||!ready||active||pending||projectBusy)return;
  try{ensurePaths(drawing)}catch(e){state(e.message);return}
  if(!confirm("Verifica che i passi salvati corrispondano alla corsa reale 200 × 280 mm. Se la calibrazione è precedente o diversa, ricalibra gli assi prima di procedere. Area libera e penna correttamente montata?"))return;
  const plan=makePlan(drawing,cfg);
  return exclusive(()=>executePhysical(plan,drawing));
}
$("start").onclick=()=>run(true);$("physical").onclick=()=>run(false);
$("repeat").onclick=()=>{if(repeatReady)run(true)};
// Piccoli effetti di notifica, interamente locali.
let audio=null;document.addEventListener("pointerdown",()=>{try{audio=audio||new (window.AudioContext||window.webkitAudioContext)();audio.resume().catch(()=>{})}catch(_){}},{passive:true});
function tone(k){if(!audio||!$("sound").checked)return;try{const arr=k==="done"?[523,659,784]:k==="change"?[660,523]:[440,660];arr.forEach((f,i)=>{let o=audio.createOscillator(),g=audio.createGain(),t=audio.currentTime+i*.14;o.frequency.value=f;g.gain.setValueAtTime(.055,t);g.gain.exponentialRampToValueAtTime(.0001,t+.22);o.connect(g);g.connect(audio.destination);o.start(t);o.stop(t+.23)})}catch(_){}}
function celebrate(){if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;const c=document.createElement("canvas");c.width=innerWidth;c.height=innerHeight;c.style.cssText="position:fixed;inset:0;pointer-events:none;z-index:30";document.body.append(c);let g=c.getContext("2d"),p=Array.from({length:80},()=>[Math.random()*c.width,-Math.random()*c.height,2+Math.random()*5,Math.random()*360]),t=performance.now();function tick(now){g.clearRect(0,0,c.width,c.height);for(const q of p){q[1]+=q[2]*2;g.fillStyle="hsl("+q[3]+" 80% 60%)";g.fillRect(q[0],q[1],6,9)}if(now-t<2300)requestAnimationFrame(tick);else c.remove()}requestAnimationFrame(tick)}
try{const savedSound=localStorage.getItem("cmes-plotter-sound");if(savedSound!==null)$("sound").checked=savedSound==="1"}catch(_){}
$("sound").onchange=()=>{try{localStorage.setItem("cmes-plotter-sound",$("sound").checked?"1":"0")}catch(_){}};
$("testSound").onclick=async()=>{if(!$("sound").checked){state("Attiva le notifiche sonore per provarle.");return}try{audio=audio||new (window.AudioContext||window.webkitAudioContext)();await audio.resume();tone("done")}catch(_){state("Audio non disponibile nel browser.")}};
draw();controls();


function drawHero(){
  const c=$("heroCanvas"),g=c.getContext("2d");g.fillStyle="#f8fbff";g.fillRect(0,0,300,420);
  g.strokeStyle="#dfebf6";g.lineWidth=.8;
  for(let x=0;x<=300;x+=20){g.beginPath();g.moveTo(x,0);g.lineTo(x,420);g.stroke()}
  for(let y=0;y<=420;y+=20){g.beginPath();g.moveTo(0,y);g.lineTo(300,y);g.stroke()}
  const palette=["#2e6ee3","#25a8a2","#f1a53e","#3764be"];g.lineWidth=1.8;
  for(let j=0;j<4;j++){g.strokeStyle=palette[j];g.beginPath();for(let i=0;i<=720;i++){let t=i/720*Math.PI*2,r=72+22*Math.cos(5*t+j*.25);let x=150+(r+3*j)*Math.cos(t),y=233+(r+3*j)*Math.sin(t);if(i===0)g.moveTo(x,y);else g.lineTo(x,y)}g.stroke()}
  g.strokeStyle="#96afc7";g.setLineDash([4,5]);g.strokeRect(40,123,220,220);g.setLineDash([]);
}
drawHero();


