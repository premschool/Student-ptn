(function () {
'use strict';
const $ = id => document.getElementById(id);
if(!Element.prototype.replaceChildren)Element.prototype.replaceChildren=function(...nodes){while(this.firstChild)this.removeChild(this.firstChild);nodes.forEach(n=>this.appendChild(n));};
const form = $('studentForm'), img = $('preview');
let cropper = null, croppedBlob = null, originalFile = null, currentUrl = null;
let busy = false, loading = false, cropReady = false, generation = 0, faceModelReady = false;
let savedCropData = null;
let authToken=null,role=null,own=null,authEpoch=0;
// Tab-scoped session: survives reload, never stores a password or a trusted client role.
function sessionStorageKey(){return 'PTN.session.v1:'+location.pathname+':'+String(window.PTN_CONFIG?.API_URL||'').trim();}
function validSessionToken(token){return typeof token==='string'&&/^[a-f0-9-]{72}$/i.test(token);}
function readSavedSession(){try{const token=sessionStorage.getItem(sessionStorageKey());return validSessionToken(token)?token:null;}catch(_){return null;}}
function saveSession(token){try{if(validSessionToken(token))sessionStorage.setItem(sessionStorageKey(),token);}catch(_){} }
function forgetSession(){try{sessionStorage.removeItem(sessionStorageKey());}catch(_){} }
function sessionRejected(error){return /กรุณาเข้าสู่ระบบใหม่/.test(String(error?.message||error||''));}

const PROFILE_FIELDS=["คำนำหน้า", "ชื่อ", "นามสกุล", "วัน/เดือน/ปี เกิด", "เลขประชาชน", "เลขที่", "หมู่ที่", "ชื่อบ้าน", "ตำบล", "อำเภอ/เขต", "จังหวัด", "รหัสไปรษณีย์"];
const CSV_HEADERS=["เลขประจำตัว", "คำนำหน้า", "ชื่อ", "นามสกุล", "วัน/เดือน/ปี เกิด", "เลขประชาชน", "ชั้นเรียน", "ห้องเรียน", "เลขที่", "หมู่ที่", "ชื่อบ้าน", "ตำบล", "อำเภอ/เขต", "จังหวัด", "รหัสไปรษณีย์"];
function readProfile(){return Object.fromEntries(PROFILE_FIELDS.map((k,i)=>[k,$('profile'+i).value.trim()]));}
function fillProfile(p={}){PROFILE_FIELDS.forEach((k,i)=>$('profile'+i).value=p[k]||'');syncName();}
function syncName(){const p=readProfile(),parts=[p['คำนำหน้า'],p['ชื่อ'],p['นามสกุล']];$('fullName').readOnly=parts.some(Boolean);if(parts.some(Boolean))$('fullName').value=parts.filter(Boolean).join(' ').replace(/\s+/g,' ');}
for(let i=0;i<3;i++)$('profile'+i).addEventListener('input',syncName);
function canRead(){return ['admin','director','staff'].includes(role);}

let initialExternalPhotoUrl='', externalPhotoTest=0;
let editing=null, existingPhoto='', dashGeneration=0, dashPage=1, dashPages=1, dashBusy=false, countsGeneration=0;
function fillRooms(level,select,placeholder=false,selected=''){
  select.replaceChildren();if(placeholder)select.add(new Option('-- เลือกชั้นเรียน --',''));if(level){const start=level==='lower'?1:4;for(let n=start;n<start+3;n++)for(let r=1;r<=3;r++){const value=`ม.${n}/${r}`;select.add(new Option(value,value));}}if(selected)select.value=selected;
}
$('level').onchange=()=>fillRooms($('level').value,$('room'),true);
fillRooms('lower',$('dashRoom'));
let roomSelectionGeneration=0;
async function selectDirectoryLevel(level,selected=''){
  const generation=++roomSelectionGeneration,epoch=authEpoch;
  const current=()=>generation===roomSelectionGeneration&&epoch===authEpoch&&$('dashLevel').value===level;
  dashGeneration++;$('studentCards').replaceChildren();$('dashRoom').replaceChildren();$('prevPage').disabled=$('nextPage').disabled=true;$('totalRoom').textContent=$('totalFiltered').textContent='—';$('pageLabel').textContent='1 / 1';
  $('directoryPagebar').hidden=level!=='alumni';
  $('dashRoomLabel').textContent=level==='alumni'?'ปีที่จบการศึกษา (พ.ศ.)':'ห้องเรียน';
  $('roomCountLabel').textContent=level==='alumni'?'ศิษย์เก่าในรุ่น':'นักเรียนในห้อง';
  $('dashRoom').disabled=true;$('refreshBtn').disabled=true;
  try{
    if(level==='alumni'){
      dashMessage('กำลังโหลดปีที่จบการศึกษา...');
      const years=await rpc('listArchiveYears');if(!current())return;
      years.forEach(y=>$('dashRoom').add(new Option('จบปี พ.ศ. '+y.slice(4),y)));
      if(!years.length){$('totalRoom').textContent=$('totalFiltered').textContent='0';refreshCounts();dashMessage('ยังไม่มีทะเบียนศิษย์เก่า');return;}
      if(years.includes(selected))$('dashRoom').value=selected;
    }else fillRooms(level,$('dashRoom'),false,selected);
    if(current())await loadDashboard(1);
  }catch(e){if(current())dashMessage(e.message,true);}
  finally{if(current()){$('dashRoom').disabled=!$('dashRoom').value;$('refreshBtn').disabled=!$('dashRoom').value;}}
}
$('dashLevel').onchange=()=>{ $('search').value='';return selectDirectoryLevel($('dashLevel').value); };
$('dashRoom').onchange=()=>loadDashboard(1);
function rpc(method,...args){
  const payload=['login','getGuestTotal'].includes(method)?args:[authToken,...args];
  const token=authToken;
  return window.PTN_API.call(method,payload).catch(error=>{
    if(token&&token===authToken&&sessionRejected(error))forgetSession();
    throw error;
  });
}
async function enterSession(res){
  if(!res||!validSessionToken(res.token)||!['admin','director','staff','student'].includes(res.role))throw new Error('ข้อมูลตอบกลับจากระบบ Session ไม่ถูกต้อง');
    authToken=res.token; role=res.role; authEpoch++;
    saveSession(authToken);
    // Initialize the next view before hiding Login; failures must remain visible.
    resetEditor();
    $('roleLabel').textContent=({admin:'ผู้ดูแลระบบ',director:'ผู้อำนวยการ (อ่านอย่างเดียว)',staff:'บุคลากร (อ่านอย่างเดียว)',student:'บัญชีนักเรียน'})[role];
    $('adminNav').hidden=!canRead();for(const id of ['navCreate','navImport','navAccounts','navPrefix','navRollover'])$(id).hidden=role!=='admin';
    syncSessionNavigation();
    $('dashLevel').querySelector('option[value=alumni]').hidden=false;$('directoryHint').hidden=role==='student';$('directoryHint').textContent=role==='student'?'':'ค้นหาและดูข้อมูลนักเรียน · แก้ไขและย้ายห้องได้เฉพาะ Admin';$('dashboardStats').hidden=role==='student';$('countStatus').hidden=role==='student';showPage('dashboard');
    $('totalAll').textContent=$('totalAlumni').textContent=$('totalRoom').textContent=$('totalFiltered').textContent='—';$('countStatus').textContent='';
    $('loginForm').reset();
    $('accessMessage').textContent='';
    $('appContent').hidden=false;
    $('accessPage').hidden=true;
    refreshGuest();if(role==='student'){await loadOwnDashboard(true);}else{$('dashLevel').value='lower';$('search').value='';await selectDirectoryLevel('lower');}
}
async function restoreSession(){
  const token=readSavedSession();if(!token)return;
  $('loginBtn').disabled=true;
  $('accessMessage').textContent='กำลังตรวจสอบการเข้าสู่ระบบเดิม...';
  try{
    const res=await window.PTN_API.call('resumeSession',[token]);
    if(!res||!['admin','director','staff','student'].includes(res.role))throw new Error('ข้อมูล Session ไม่ถูกต้อง');
    await enterSession({token,role:res.role});
  }catch(error){
    if(sessionRejected(error))forgetSession();
    authEpoch++;dashGeneration++;countsGeneration++;authToken=null;role=null;own=null;
    clearOwnProfile();$('appContent').hidden=true;$('accessPage').hidden=false;
    $('accessMessage').textContent=sessionRejected(error)?'หมดอายุหรือบัญชีถูกเปลี่ยนแปลง กรุณาเข้าสู่ระบบใหม่':('คืนสถานะไม่สำเร็จ: '+(error.message||error)+' · รีเฟรชเพื่อลองอีกครั้ง หรือเข้าสู่ระบบใหม่');
  }finally{$('loginBtn').disabled=false;}
}
// No native form navigation: button and Enter both call the same asynchronous handler.
async function handleLogin(event) {
  if(event) event.preventDefault();
  if(!window.ptnReady || $('loginBtn').disabled || ! $('loginForm').reportValidity()) return;
  $('loginBtn').disabled=true;
  $('accessMessage').textContent='กำลังเข้าสู่ระบบ...';
  let res;
  try {
    res=await rpc('login',$('loginUser').value.trim(),$('loginPass').value);
    if(!res || typeof res.token!=='string' || !res.token || !['admin','director','staff','student'].includes(res.role)) throw new Error('ข้อมูลตอบกลับจากระบบ Login ไม่ถูกต้อง กรุณาตรวจสอบ Deployment');
    await enterSession(res);
  } catch(err) {
    const detail=err && err.message ? err.message : String(err);
    if(authToken) { forgetSession(); try { await rpc('logout'); } catch(ignore) {} }
    authEpoch++; dashGeneration++; countsGeneration++;
    authToken=null; role=null; own=null;
    clearOwnProfile();$('appContent').hidden=true; $('accessPage').hidden=false;
    $('accessMessage').textContent=detail;
  } finally { $('loginBtn').disabled=false; }
}
$('loginBtn').addEventListener('click',handleLogin);
$('loginForm').addEventListener('submit',handleLogin);
$('loginForm').addEventListener('keydown',function(event){
  if(event.key==='Enter' && !event.isComposing && event.target.tagName==='INPUT') handleLogin(event);
});
$('logoutBtn').onclick=async()=>{if(busy||dashBusy)return;const old=authToken;forgetSession();$('logoutBtn').disabled=true;try{if(old)await rpc('logout');}catch(e){}authEpoch++;dashGeneration++;countsGeneration++;authToken=null;role=null;own=null;clearPrefixPlan();clearOwnProfile();closeDetails();$('viewerPassword').value='';$('accountStatus').textContent='';$('importForm').reset();$('importMessage').textContent='';resetEditor();$('studentCards').replaceChildren();$('search').value='';$('studentInfo').textContent='';$('studentInfo').hidden=true;$('accessMessage').textContent='';$('appContent').hidden=true;$('accessPage').hidden=false;};
$('confirmBtn').onclick=()=>{if(role!=='student'||!own||busy)return;resetEditor();$('level').value=Number(own.room[2])<=3?'lower':'upper';fillRooms($('level').value,$('room'),true,own.room);$('fullName').value=own.fullName;$('studentId').value=own.studentId;updateFileName();$('studentInfo').hidden=false;$('studentInfo').textContent=own.studentId+' · '+own.fullName+' · '+own.room;showPage('editor');if(own.alumni){$('studentInfo').textContent+=' · จบปี '+own.graduationYear;$('workLearn').value=own.workLearn;$('alumniPhone').value=own.phone;$('uploadBtn').textContent='บันทึกข้อมูลศิษย์เก่า';}message('เลือกรูปภาพใหม่แล้ว Crop ก่อนบันทึก','ok');updateControls();loadOwnPhoto();};
$('cancelOwnConfirm').onclick=()=>{showPage('dashboard');loadOwnDashboard(false);};
fillRooms('lower',$('importRoom'));$('importLevel').onchange=()=>fillRooms($('importLevel').value,$('importRoom'));
$('downloadTemplate').onclick=()=>{const a=document.createElement('a');const url=URL.createObjectURL(new Blob(['\uFEFF'+CSV_HEADERS.join(',')+'\r\n'],{type:'text/csv;charset=utf-8'}));a.href=url;a.download='PTN_student_template.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);};
$('importForm').onsubmit=async e=>{e.preventDefault();if(busy||role!=='admin')return;const file=$('importFile').files[0];if(!file)return;if(file.size>1000000){await dialog('error','ไฟล์ใหญ่เกินไป','กรุณาใช้ CSV ไม่เกิน 1 MB');return;}const room=$('importRoom').value;if(!await confirmAction('นำเข้ารายชื่อ','เทมเพลตใหม่จะแยกห้องอัตโนมัติและอัปเดตรหัสเดิมในห้องเดิม (ไม่ลบภาพ)' ,'นำเข้า'))return;busy=true;updateControls();$('importMessage').textContent='กำลังนำเข้า...';try{const csv=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('อ่านไฟล์ไม่สำเร็จ'));reader.readAsText(file,'UTF-8');});const result=await rpc('importStudents',room,csv,$('onlyM1').checked);$('importForm').reset();$('importMessage').textContent='นำเข้าสำเร็จ '+result.count+' คน';await dialog('success','นำเข้าสำเร็จ','เพิ่มใหม่ '+result.added+' คน · อัปเดต '+result.updated+' คน');refreshCounts();}catch(e){$('importMessage').textContent=e.message;await dialog('error','นำเข้าไม่สำเร็จ',e.message);}finally{busy=false;updateControls();}};
$('navImport').onclick=async()=>{if(busy||dashBusy||role!=='admin')return;if(!$('editorPage').hidden&&!await leaveEditor())return;resetEditor();showPage('import');};
function studentKey(s){return {room:s.sheetKey||s.room,id:s.id,revision:s.revision};}
function setAdminMenu(open){
  const expanded=role==='admin'&&!!open;
  $('adminNav').classList.toggle('nav-open',expanded);
  $('navToggle').setAttribute('aria-expanded',String(expanded));
  $('navToggle').setAttribute('aria-label',expanded?'ปิดเมนูผู้ดูแลระบบ':'เปิดเมนูผู้ดูแลระบบ');
}
function syncSessionNavigation(){
  const student=role==='student';
  $('appContent').classList.toggle('student-compact',student);
  $('sessionBar').classList.toggle('student-session',student);
  $('sessionBar').classList.toggle('admin-session',role==='admin');
  $('roleLabel').hidden=student;
  $('studentAccountBtn').hidden=!student;
  $('studentAccountBtn').textContent=$('roleLabel').textContent||'บัญชีนักเรียน';
  $('adminNav').dataset.admin=String(role==='admin');
  setAdminMenu(false);
}
$('navToggle').onclick=()=>{if(role==='admin')setAdminMenu(!$('adminNav').classList.contains('nav-open'));};
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&$('adminNav').classList.contains('nav-open')){setAdminMenu(false);if($('navToggle').getClientRects().length)$('navToggle').focus();}});
$('studentAccountBtn').onclick=async()=>{
  if(role!=='student'||busy||loading||dashBusy)return;
  if(!$('editorPage').hidden){await $('backVillage').onclick();return;}
  if(!$('studentConfirm').hidden){$('cancelOwnConfirm').onclick();return;}
  if(!$('dashboardPage').hidden){$('ownPage').scrollIntoView({block:'start',behavior:'auto'});return;}
  showPage('dashboard');loadOwnDashboard(false);
};
function showPage(page){setAdminMenu(false);$('prefixPage').hidden=page!=='prefix'||role!=='admin';$('navPrefix').classList.toggle('active',page==='prefix');if(page!=='prefix')clearPrefixPlan();$('ownPage').hidden=!(role==='student'&&page==='dashboard');$('backVillage').hidden=role!=='student'||page!=='editor';$('rolloverPage').hidden=page!=='rollover';$('navRollover').classList.toggle('active',page==='rollover');$('accountsPage').hidden=page!=='accounts';$('navAccounts').classList.toggle('active',page==='accounts');closeDetails();$('editorPage').hidden=page!=='editor';$('dashboardPage').hidden=page!=='dashboard'||(role==='student'&&!own);$('studentConfirm').hidden=page!=='confirm';$('importPage').hidden=page!=='import';$('navImport').classList.toggle('active',page==='import');$('navCreate').classList.toggle('active',page==='editor');$('navDashboard').classList.toggle('active',page==='dashboard');}
function resetEditor(){editing=null;existingPhoto='';initialExternalPhotoUrl='';externalPhotoTest++;form.reset();$('externalPhotoStatus').textContent='';fillProfile();updateFileName();fillRooms('',$('room'),true);resetPhoto();$('editBanner').hidden=true;$('uploadBtn').textContent=role==='admin'?'บันทึกข้อมูล (แนบภาพได้)':'บันทึกภาพนักเรียน';updateControls();}
async function confirmAction(title,text,confirmText='ยืนยัน'){if(window.Swal){const r=await Swal.fire({icon:'warning',title,text,showCancelButton:true,confirmButtonText:confirmText,cancelButtonText:'ยกเลิก',confirmButtonColor:'#a32626'});return r.isConfirmed;}return confirm(title+'\n'+text);}
function nativePasswordPrompt(title,text,confirmText){return new Promise(resolve=>{
  const modal=$('nativePassword'),f=$('nativePasswordForm'),input=$('nativePasswordInput');let previous=document.activeElement;
  $('nativePasswordTitle').textContent=title;$('nativePasswordText').textContent=text;$('nativePasswordSubmit').textContent=confirmText;input.value='';modal.hidden=false;
  function close(value){modal.hidden=true;input.value='';f.onsubmit=null;$('nativePasswordCancel').onclick=null;modal.onkeydown=null;if(previous&&previous.focus)previous.focus();resolve(value);}
  f.onsubmit=e=>{e.preventDefault();if(input.value)close(input.value);};$('nativePasswordCancel').onclick=()=>close(null);modal.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();close(null);}};input.focus();
});}
async function requestCrudPassword(title,text,confirmText){
  if(!window.Swal)return nativePasswordPrompt(title,text,confirmText);
  const result=await Swal.fire({icon:'warning',title,text,input:'password',inputLabel:'รหัสผ่านเพื่อยืนยัน',inputPlaceholder:'กรอกรหัสผ่าน',inputAttributes:{autocomplete:'off',maxlength:'128'},showCancelButton:true,confirmButtonText:confirmText,cancelButtonText:'ยกเลิก',confirmButtonColor:confirmText==='ลบข้อมูล'?'#a32626':'#1659ad',inputValidator:v=>!v?'กรุณากรอกรหัสผ่าน':undefined,allowOutsideClick:false});
  return result.isConfirmed&&typeof result.value==='string'&&result.value?result.value:null;
}
async function leaveEditor(){if(busy)return false;if(editing||originalFile||$('fullName').value||$('studentId').value){if(!await confirmAction('ละทิ้งการแก้ไข?','ข้อมูลที่ยังไม่ได้บันทึกจะหายไป','ละทิ้ง'))return false;}return true;}
$('navCreate').onclick=async()=>{if(role!=='admin'||busy||dashBusy)return;if(!$('editorPage').hidden&&!editing)return;if(!$('editorPage').hidden&&!await leaveEditor())return;resetEditor();showPage('editor');};
$('navDashboard').onclick=async()=>{if(busy||dashBusy)return;if(!$('editorPage').hidden&&!await leaveEditor())return;resetEditor();showPage('dashboard');loadDashboard(1);};
$('cancelEdit').onclick=async()=>{if(busy||!await leaveEditor())return;resetEditor();showPage('dashboard');loadDashboard(dashPage);};
function renderExisting(){if(role==='student'&&own){loadOwnPhoto();return;}if(editing&&existingPhoto){img.referrerPolicy='no-referrer';img.src=existingPhoto;setPhotoVisible(true);$('photoBox').classList.add('final');message('ใช้ภาพเดิม หรือเลือกภาพใหม่เพื่อ Crop');}}
async function startEdit(s){if(role!=='admin'||dashBusy||busy)return;dashBusy=true;try{const details=await rpc('getStudentDetails',studentKey(s));resetEditor();editing=s;existingPhoto='';initialExternalPhotoUrl=details.lh3Url||'';$('externalPhotoUrl').value=initialExternalPhotoUrl;$('level').value=Number(s.room[2])<=3?'lower':'upper';fillRooms($('level').value,$('room'),true,s.room);$('fullName').value=s.fullName;fillProfile(details.profile);$('studentId').value=s.studentId;updateFileName();$('editBanner').hidden=false;$('editTitle').textContent='แก้ไข: '+s.fullName;$('uploadBtn').textContent='บันทึกการแก้ไข';showPage('editor');loading=true;updateControls();message('กำลังโหลดภาพเดิม...');const target=editing;try{const url=await resolvePhoto(details.lh3Url,()=>rpc('getStudentPhoto',studentKey(s),false),()=>editing===target&&!originalFile&&role==='admin');if(editing===target&&!originalFile){existingPhoto=url||'';if(url)renderExisting();else message('ยังไม่มีภาพ สามารถเพิ่มภาพภายหลังได้');}}catch(e){if(editing===target&&!originalFile)message('โหลดภาพเดิมไม่สำเร็จ สามารถแก้ข้อมูลหรือเลือกภาพใหม่ได้','error');}finally{if(editing===target&&!originalFile){loading=false;updateControls();}}}catch(e){await dialog('error','โหลดข้อมูลไม่สำเร็จ',e.message);}finally{dashBusy=false;}}
let detailEpoch=0,detailRecord=null,detailSaving=false;
function syncDetailContact(){
  const editable=role==='admin'&&!!detailRecord;
  $('detailPhone').readOnly=$('detailWorkLearn').readOnly=!editable||detailSaving;
  $('detailSave').hidden=!editable;
  $('detailSave').disabled=!editable||detailSaving||($('detailPhone').value.trim()===detailRecord.phone&&$('detailWorkLearn').value.trim()===detailRecord.workLearn);
  $('closeDetails').disabled=detailSaving;
}
function detailStatus(text,error=false){$('detailSaveStatus').textContent=text;$('detailSaveStatus').dataset.error=String(error);}
$('detailPhone').addEventListener('input',syncDetailContact);
$('detailWorkLearn').addEventListener('input',syncDetailContact);
$('detailSave').onclick=async()=>{
  if(role!=='admin'||!detailRecord||detailSaving||busy||dashBusy||$('detailSave').disabled)return;
  const record=detailRecord,epoch=detailEpoch,auth=authEpoch;
  const current=()=>detailRecord===record&&epoch===detailEpoch&&auth===authEpoch&&role==='admin'&&!$('detailModal').hidden;
  const phone=$('detailPhone').value.trim(),workLearn=$('detailWorkLearn').value.trim();
  if(phone&&!/^0\d{8,9}$/.test(phone)){detailStatus('เบอร์โทรต้องเป็นตัวเลข 9–10 หลัก ขึ้นต้นด้วย 0 หรือเว้นว่าง',true);return;}
  if(workLearn.length>500||/^[=+\-@]/.test(workLearn)){detailStatus('ข้อความไม่ถูกต้อง (สูงสุด 500 ตัวอักษร และไม่ขึ้นต้นด้วยเครื่องหมายสูตร)',true);return;}
  detailSaving=true;dashBusy=true;syncDetailContact();detailStatus('');
  try{
    const password=await requestCrudPassword('ยืนยันบันทึกข้อมูล','บันทึกเบอร์โทรติดต่อและ work-learn','บันทึก');
    if(password===null||!current())return;
    detailStatus('กำลังบันทึก…');
    const result=await rpc('updateStudentContact',record.key,{phone,workLearn},password);
    if(!current())return;
    if(!result||!result.success||!Number.isFinite(result.revision))throw new Error('ผลการบันทึกไม่สมบูรณ์ กรุณาโหลดข้อมูลใหม่');
    record.key.revision=result.revision;record.card.revision=result.revision;
    record.phone=result.phone;record.workLearn=result.workLearn;
    $('detailPhone').value=result.phone;$('detailWorkLearn').value=result.workLearn;
    detailStatus('✓ บันทึกข้อมูลสำเร็จ');
  }catch(e){if(current())detailStatus(e.message,true);}
  finally{detailSaving=false;dashBusy=false;if(current())syncDetailContact();}
};
function clearDetailValues(){
  $('detailValues').replaceChildren();
  $('detailContact').hidden=true;
  detailRecord=null;
  $('detailWorkSection').hidden=true;
  $('detailPhone').value='';
  $('detailWorkLearn').value='';
  detailStatus('');syncDetailContact();
  $('detailPhoto').replaceChildren();
  $('detailExtraValues').replaceChildren();
  $('detailExtra').open=false;
  $('detailExtra').hidden=true;
}
function closeDetails(){detailEpoch++;$('detailModal').hidden=true;$('detailTitle').textContent='ข้อมูลนักเรียน';clearDetailValues();}
$('closeDetails').onclick=()=>{if(!detailSaving)closeDetails();};
function orderedDetailFields(d){
  const p=d.profile||{};
  const year=d.alumni?String(d.sheetKey||'').replace(/^old-/,''):'';
  const room=d.alumni&&year?`${d.room||'—'} · ศิษย์เก่าจบปี พ.ศ. ${year}`:d.room;
  return [
    ['เลขประจำตัว',d.studentId],
    ['ชั้นเรียน',room],
    ['คำนำหน้าชื่อ',p['คำนำหน้า']],
    ['ชื่อ',p['ชื่อ']],
    ['นามสกุล',p['นามสกุล']],
    ['ชื่อหมู่บ้าน',p['ชื่อบ้าน']],
    ['บ้านเลขที่',p['เลขที่']],
    ['หมู่',p['หมู่ที่']],
    ['ตำบล',p['ตำบล']],
    ['อำเภอ/เขต',p['อำเภอ/เขต']],
    ['จังหวัด',p['จังหวัด']],
    ['รหัสไปรษณีย์',p['รหัสไปรษณีย์']],
    ['จำนวนครั้งที่ Login',String(d.guest??0)]
  ];
}
function formatDetailBirthDate(value){
  const text=String(value??'').trim();
  const thaiDigits='๐๑๒๓๔๕๖๗๘๙';
  const numeric=text.replace(/[๐-๙]/g,c=>String(thaiDigits.indexOf(c)));
  const dmy=numeric.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  const ymd=numeric.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if(!dmy&&!ymd)return text;
  const day=Number(dmy?dmy[1]:ymd[3]),month=Number(dmy?dmy[2]:ymd[2]),year=Number(dmy?dmy[3]:ymd[1]);
  const ce=year>=2400?year-543:year;
  if(ce<1900||ce>2100||month<1||month>12||day<1||day>31)return text;
  const check=new Date(Date.UTC(ce,month-1,day));
  if(check.getUTCFullYear()!==ce||check.getUTCMonth()!==month-1||check.getUTCDate()!==day)return text;
  const months=['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
  return `${day} ${months[month-1]} ${ce+543}`;
}
function extraDetailFields(d){
  const p=d.profile||{};
  return [['เลขประชาชน',p['เลขประชาชน']],['วัน/เดือน/ปี เกิด',formatDetailBirthDate(p['วัน/เดือน/ปี เกิด'])]];
}
function renderDetailFields(target,fields){
  for(const [k,v] of fields){
    const dt=document.createElement('dt'),dd=document.createElement('dd');
    dt.textContent=k;
    dd.textContent=v===undefined||v===null||v===''?'—':String(v);
    target.append(dt,dd);
  }
}
async function openDetails(s){
  if(!canRead()||detailSaving)return;
  const epoch=++detailEpoch,auth=authEpoch;
  $('detailModal').hidden=false;
  $('detailTitle').textContent='กำลังโหลดข้อมูล…';
  clearDetailValues();
  $('detailPhoto').textContent='กำลังโหลดภาพ…';
  const current=()=>epoch===detailEpoch&&auth===authEpoch&&canRead()&&!$('detailModal').hidden;
  try{
    const d=await rpc('getStudentDetails',studentKey(s));
    if(!current())return;
    $('detailTitle').textContent=d.fullName;
    renderDetailFields($('detailValues'),orderedDetailFields(d));
    detailRecord={key:studentKey(d),card:s,phone:String(d.phone??'').trim(),workLearn:String(d.workLearn??'').trim()};
    $('detailPhone').value=detailRecord.phone;
    $('detailWorkLearn').value=detailRecord.workLearn;
    $('detailContact').hidden=false;$('detailWorkSection').hidden=false;syncDetailContact();
    renderDetailFields($('detailExtraValues'),extraDetailFields(d));
    $('detailExtra').hidden=false;
    $('detailExtra').open=true;
    // Column H first, then the existing authorized full-size Drive photo API.
    // The epoch guard prevents a late image from appearing in another record.
    const direct=safeLh3(d.lh3Url);
    if(!direct&&!d.hasPhoto&&!s.hasPhoto){$('detailPhoto').textContent='ยังไม่มีภาพ';return;}
    await mountRecordPhoto($('detailPhoto'),direct,()=>rpc('getStudentPhoto',studentKey(s),false),current);
  }catch(e){if(current()){$('detailTitle').textContent=e.message;$('detailPhoto').textContent='ไม่สามารถโหลดข้อมูล';}}
}
async function viewerStatus(){if(role!=='admin')return;const epoch=authEpoch;try{const rows=await rpc('getViewerStatus');if(epoch!==authEpoch)return;const select=$('viewerRole'),previous=select.value;select.replaceChildren(new Option('-- เลือกบัญชี --',''));for(const x of rows){select.add(new Option(x.username+' ('+x.role+') · '+(x.configured?'เปิดใช้งาน':'ยังไม่ตั้งรหัส'),x.username));}if(rows.some(x=>x.username===previous))select.value=previous;$('accountStatus').textContent=rows.length?'บัญชีบุคลากร '+rows.length+' บัญชี':'ยังไม่มีบัญชี Director/Staff — เพิ่มในชีต setting';}catch(e){if(epoch===authEpoch)$('accountStatus').textContent=e.message;}}
$('navAccounts').onclick=async()=>{if(role!=='admin'||busy||dashBusy)return;if(!$('editorPage').hidden&&!await leaveEditor())return;resetEditor();showPage('accounts');viewerStatus();};
async function changeViewer(disable){if(role!=='admin'||busy||dashBusy)return;const viewer=$('viewerRole').value,p=$('viewerPassword').value;if(!viewer){await dialog('warning','กรุณาเลือกบัญชี','เลือก username ก่อนดำเนินการ');return;}if(!disable&&(p.length<6||p.length>128||/^\s*$/.test(p)||/[\x00-\x1f\x7f]/.test(p))){await dialog('warning','รหัสผ่านไม่ครบเงื่อนไข','กรุณากรอกรหัสผ่าน 6–128 ตัวอักษร (ใช้ตัวเลขล้วนได้)');return;}dashBusy=true;try{const pin=await requestCrudPassword('ยืนยันจัดการบัญชี',viewer,disable?'ปิดบัญชี':'บันทึก');if(pin===null)return;await (disable?rpc('disableViewer',viewer,pin):rpc('setViewerPassword',viewer,p,pin));$('viewerPassword').value='';await viewerStatus();await dialog('success','บันทึกสำเร็จ','อัปเดตบัญชี '+viewer+' แล้ว');}catch(e){await dialog('error','ไม่สำเร็จ',e.message);}finally{dashBusy=false;}}
$('setViewer').onclick=()=>changeViewer(false);$('disableViewer').onclick=()=>changeViewer(true);
function dashMessage(text,error=false){$('dashStatus').textContent=text;$('dashStatus').className='status '+(error?'error':'');}
function refreshCounts(){
  const token=++countsGeneration;
  $('countStatus').textContent='';
  $('totalAll').textContent=$('totalAlumni').textContent='—';
  if(role==='student')return;
  rpc('getRoomCounts',true).then(result=>{
    if(token!==countsGeneration)return;
    if(!result||!Number.isSafeInteger(result.current)||result.current<0||!Number.isSafeInteger(result.alumni)||result.alumni<0){
      if(Array.isArray(result))$('totalAll').textContent=result.reduce((n,x)=>n+Number(x.count||0),0).toLocaleString('th-TH');
      $('countStatus').textContent='กรุณาอัปเดต Code.gs เป็น V6.5.3 และ Deploy New version เพื่อแสดงยอดศิษย์เก่า';return;
    }
    $('totalAll').textContent=result.current.toLocaleString('th-TH');
    $('totalAlumni').textContent=result.alumni.toLocaleString('th-TH');
  }).catch(e=>{if(token===countsGeneration){$('countStatus').textContent='โหลดจำนวนรวมไม่สำเร็จ: '+e.message;}});
}
// Icon buttons preserve the existing role checks and action handlers.
function cardActionButton(label, icon, action, danger=false){
  const button=document.createElement('button');
  button.type='button';
  button.className='card-action-icon'+(danger?' danger':'');
  button.title=label;
  button.setAttribute('aria-label',label);
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  Object.entries({width:'20',height:'20',viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'2','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',focusable:'false'}).forEach(([key,value])=>svg.setAttribute(key,value));
  const paths={
    view:['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z','M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
    edit:['m16 3 5 5L8 21H3v-5L16 3Z','m13 6 5 5'],
    delete:['M3 6h18','M9 6V3h6v3','M5 6l1 15h12l1-15','M10 10v7M14 10v7']
  };
  for(const d of paths[icon]){const path=document.createElementNS(ns,'path');path.setAttribute('d',d);svg.appendChild(path);}
  button.appendChild(svg);
  button.onclick=action;
  return button;
}
function makeCard(s){
  const card=document.createElement('article');card.className='student';
  const photo=document.createElement('div');photo.className='student-photo';photo.textContent='กำลังโหลดภาพ…';
  const info=document.createElement('div');info.className='student-info';
  const name=document.createElement('p');name.className='student-name';name.textContent=s.fullName;
  const id=document.createElement('p');id.className='student-id';id.textContent=(role==='student'?'':s.studentId+' · ')+s.room+((s.sheetKey||'').startsWith('old-')?' · จบปี พ.ศ. '+s.sheetKey.slice(4):'');
  const actions=document.createElement('div');actions.className='student-actions';
  if(canRead())actions.append(cardActionButton('ดูข้อมูล','view',()=>openDetails(s)));
  if(role==='admin'&&!s.alumni)actions.append(cardActionButton('แก้ไข','edit',()=>startEdit(s)),cardActionButton('ลบ','delete',()=>removeStudent(s),true));
  info.append(name,id);if(canRead())info.append(actions);card.append(photo,info);return {card,photo,s};
}
async function loadPhotos(items,token){
  let index=0;async function worker(){while(index<items.length&&token===dashGeneration){const item=items[index++];if(!item.s.hasPhoto&&!item.s.lh3Url){item.photo.textContent='ยังไม่มีภาพ';continue;}await mountRecordPhoto(item.photo,item.s.lh3Url,()=>rpc('getStudentPhoto',studentKey(item.s),true),()=>token===dashGeneration);}}
  await Promise.all([worker(),worker(),worker()]);
}
// V7.0.8: show every matching student in a current classroom, in one view.
async function loadDashboard(page=1){
  const token=++dashGeneration, room=$('dashRoom').value,q=$('search').value;
  const allRoom=$('dashLevel').value!=='alumni';
  const current=()=>token===dashGeneration;
  $('directoryPagebar').hidden=allRoom;
  if(!room){dashMessage(allRoom?'กรุณาเลือกห้องเรียน':'ยังไม่มีทะเบียนศิษย์เก่า');return;}
  dashMessage('กำลังโหลดข้อมูล...');$('studentCards').replaceChildren();
  $('prevPage').disabled=$('nextPage').disabled=true;
  $('totalRoom').textContent=$('totalFiltered').textContent='—';refreshCounts();
  try{
    const res=await rpc('listStudents',room,q,allRoom?'all':page);
    if(!current())return;
    let students=res.students.slice();
    // Compatibility with an older GAS deployment that returns only 8 records.
    if(allRoom && res.pages>1){
      for(let p=2;p<=res.pages;p++){
        dashMessage(`กำลังโหลดข้อมูลนักเรียน ${students.length} / ${res.filtered} คน...`);
        const next=await rpc('listStudents',room,q,p);
        if(!current())return;
        if(next.page!==p||next.pages!==res.pages||next.filtered!==res.filtered||next.total!==res.total)throw new Error('ข้อมูลมีการเปลี่ยนแปลง กรุณาค้นหา / รีเฟรชอีกครั้ง');
        students.push(...next.students);
      }
    }
    if(allRoom&&(students.length!==res.filtered||new Set(students.map(s=>s.id)).size!==students.length))throw new Error('โหลดรายชื่อนักเรียนไม่ครบ กรุณาค้นหา / รีเฟรชอีกครั้ง');
    dashPage=allRoom?1:res.page;dashPages=allRoom?1:res.pages;
    $('totalRoom').textContent=res.total;$('totalFiltered').textContent=res.filtered;
    $('pageLabel').textContent=`${dashPage} / ${dashPages}`;
    $('prevPage').disabled=allRoom||dashPage<=1;$('nextPage').disabled=allRoom||dashPage>=dashPages;
    dashMessage(allRoom?`${res.room} · แสดง ${students.length} จาก ${res.total} คน`:`${res.room} · ${res.filtered} รายการ`);
    if(!students.length){const empty=document.createElement('div');empty.className='empty';empty.textContent='ไม่พบข้อมูลนักเรียน';$('studentCards').append(empty);return;}
    const items=students.map(makeCard);$('studentCards').append(...items.map(x=>x.card));
    loadPhotos(items,token);
  }catch(e){if(current())dashMessage(e.message,true);}
}
$('dashboardFilter').onsubmit=e=>{e.preventDefault();loadDashboard(1);};$('prevPage').onclick=()=>loadDashboard(dashPage-1);$('nextPage').onclick=()=>loadDashboard(dashPage+1);
async function removeStudent(s){if(role!=='admin'||dashBusy||busy)return;dashBusy=true;try{const password=await requestCrudPassword('ยืนยันการลบข้อมูล',s.fullName+' · '+s.studentId+' — จะลบรายการและภาพตัวอย่างออกจากชีต แต่เก็บไฟล์เดิมใน Drive','ลบข้อมูล');if(password===null)return;const res=await rpc('deleteStudent',studentKey(s),password);await dialog(res.warning?'warning':'success','ลบข้อมูลแล้ว',res.warning||'ลบรายการออกจากทำเนียบเรียบร้อย');loadDashboard(dashPage);}catch(e){await dialog('error','ลบไม่สำเร็จ',e.message);}finally{dashBusy=false;}}

function message(text, kind='') { $('status').textContent=text; $('status').className='status '+kind; }
function dialog(icon,title,text) { if(window.Swal) return Swal.fire({icon,title,text,confirmButtonText:'ตกลง',confirmButtonColor:'#1659ad'}); alert(title+'\n'+text); return Promise.resolve(); }
function directUrlChanged(){return role==='admin'&&!!editing&&$('externalPhotoUrl').value.trim()!==initialExternalPhotoUrl;}
function updateControls(){
  const student=role==='student',alumni=student&&!!own&&!!own.alumni,blocked=!authToken||busy||(!student&&role!=='admin')||(student&&!own);$('alumniFields').hidden=!alumni;$('workLearn').disabled=$('alumniPhone').disabled=!alumni||busy;$('profileFields').hidden=role!=='admin';for(let i=0;i<PROFILE_FIELDS.length;i++)$('profile'+i).disabled=busy||role!=='admin';
  const externalEdit=role==='admin'&&!!editing;$('externalPhotoField').hidden=!externalEdit;$('externalPhotoUrl').disabled=!externalEdit||busy;$('testExternalPhoto').disabled=!externalEdit||busy;$('saveExternalPhoto').disabled=!externalEdit||busy||loading;
  ['level','room','fullName','studentId'].forEach(id=>$(id).disabled=busy||student);$('studentForm').querySelector('.fields').hidden=student;
  $('navCreate').disabled=$('navDashboard').disabled=$('navImport').disabled=$('navRollover').disabled=$('navAccounts').disabled=$('navPrefix').disabled=$('importBtn').disabled=busy;$('logoutBtn').disabled=busy||dashBusy;$('studentAccountBtn').disabled=busy||loading||dashBusy;$('cancelEdit').disabled=busy;
  $('camera').disabled=$('cameraRear').disabled=true;$('gallery').disabled=blocked; for(const id of ['takeBtn','rearBtn','galleryBtn']) $(id).classList.toggle('off',blocked);
  $('cropBtn').disabled=blocked||loading||!cropReady||!cropper;
  $('editBtn').disabled=blocked||loading||!croppedBlob||!originalFile;
  $('clearBtn').disabled=blocked||!originalFile;
  $('uploadBtn').disabled=blocked||loading||(!directUrlChanged()&&!croppedBlob&&((student&&!alumni)||!!originalFile));
}
function destroyCropper(){ if(cropper){cropper.destroy();cropper=null;} cropReady=false; }
function releaseUrl(){ if(currentUrl){URL.revokeObjectURL(currentUrl);currentUrl=null;} }
function setPhotoVisible(visible){$('photoBox').classList.remove('final');img.hidden=!visible;$('placeholder').hidden=visible;$('photoBox').classList.toggle('has-image',visible);}
window.addEventListener('load', async ()=>{
  try{ if(window.faceapi){await faceapi.nets.tinyFaceDetector.loadFromUri('https://justadudewhohacks.github.io/face-api.js/models');faceModelReady=true;} }catch(e){console.warn('Optional face detection unavailable',e);}
});
// Native file inputs occupy the entire visible control. No simulated click or camera stream.
for(const input of [$('camera'),$('cameraRear'),$('gallery')]) input.addEventListener('change',e=>{
  const file=e.target.files&&e.target.files[0];e.target.value='';
  if(file&&!busy&&!e.target.disabled)selectPhoto(file);
});
function updateFileName(){const id=$('studentId').value;$('fileNameHint').textContent=/^\d{5}$/.test(id)?'ptn'+id+'.jpg':'ptnXXXXX.jpg';}
$('studentId').addEventListener('input',e=>{e.target.value=e.target.value.replace(/[^0-9]/g,'').slice(0,5);updateFileName();});
async function selectPhoto(file){
  if(file.type&&!file.type.startsWith('image/')&&!/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name||'')){await dialog('warning','ไฟล์ไม่ถูกต้อง','กรุณาเลือกไฟล์รูปภาพ');return;}
  if(file.size>25*1024*1024){await dialog('warning','ไฟล์มีขนาดใหญ่','กรุณาเลือกรูปไม่เกิน 25 MB');return;}
  originalFile=file;savedCropData=null;await openCrop(file,true);
}
function loadImage(element,url){return new Promise((resolve,reject)=>{
  let timer;const finish=(err)=>{clearTimeout(timer);element.removeEventListener('load',ok);element.removeEventListener('error',bad);err?reject(err):resolve();};const ok=()=>finish();const bad=()=>finish(new Error('เปิดไฟล์ภาพไม่ได้ กรุณาเลือก JPEG หรือ PNG (iPhone: ตั้งกล้องเป็น Most Compatible)'));
  element.addEventListener('load',ok);element.addEventListener('error',bad);timer=setTimeout(()=>finish(new Error('เปิดภาพนานเกินไป กรุณาเลือกรูปที่มีขนาดเล็กลง')),20000);element.src=url;if(element.complete&&element.naturalWidth)ok();
});}
// Native, local canvas crop fallback when Cropper.js or its stylesheet cannot load.
function nativeCropper(source,previous,face){
  const canvas=document.createElement('canvas');canvas.width=300;canvas.height=400;canvas.className='native-preview';source.hidden=true;source.parentNode.appendChild(canvas);const controls=$('fallbackCrop');controls.hidden=false;
  const z=$('cropZoom'),x=$('cropX'),y=$('cropY');const W=source.naturalWidth,H=source.naturalHeight,bh=Math.min(H,W*4/3),bw=bh*3/4;
  z.value='1';x.value=y.value='50';
  const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
  function rect(){const w=bw/Number(z.value),h=bh/Number(z.value);return {x:(W-w)*Number(x.value)/100,y:(H-h)*Number(y.value)/100,width:w,height:h};}
  function draw(c){const r=rect(),ctx=c.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';ctx.drawImage(source,r.x,r.y,r.width,r.height,0,0,c.width,c.height);return c;}
  function setData(r){z.value=String(clamp(bw/r.width,1,4));const d=rect();x.value=String(W-d.width>0?clamp(r.x/(W-d.width)*100,0,100):50);y.value=String(H-d.height>0?clamp(r.y/(H-d.height)*100,0,100):50);draw(canvas);}
  [z,x,y].forEach(el=>el.oninput=()=>draw(canvas));if(previous)setData(previous);else if(face){const b=face.box,h=Math.min(Math.max(b.height*2.4,b.width*2.2*4/3),bh),w=h*3/4;setData({x:b.x+b.width/2-w/2,y:b.y+b.height/2-h*.39,width:w,height:h});}else draw(canvas);
  return {getData:rect,setData,getCroppedCanvas(o){const c=document.createElement('canvas');c.width=o.width;c.height=o.height;return draw(c);},destroy(){[z,x,y].forEach(el=>el.oninput=null);controls.hidden=true;canvas.remove();source.hidden=false;}};
}
async function openCrop(file,detect){
  const token=++generation;loading=true;croppedBlob=null;destroyCropper();releaseUrl();setPhotoVisible(true);updateControls();message('กำลังเตรียมภาพ...');
  try{
    currentUrl=URL.createObjectURL(file);await loadImage(img,currentUrl);if(token!==generation)return;
    let face=null;
    if(detect&&faceModelReady){
      try{face=await Promise.race([faceapi.detectSingleFace(img,new faceapi.TinyFaceDetectorOptions()),new Promise(resolve=>setTimeout(()=>resolve(null),2200))]);}catch(e){console.warn(e);}
    }
    if(token!==generation)return;
    if(!window.Cropper){cropper=nativeCropper(img,!detect?savedCropData:null,face);cropReady=true;loading=false;updateControls();message('โหมด Crop สำรอง · ปรับซูมและตำแหน่ง แล้วกด Crop ภาพ');return;}
    try{cropper=new Cropper(img,{aspectRatio:3/4,viewMode:1,autoCropArea:0.88,dragMode:'move',movable:true,zoomable:true,cropBoxResizable:true,background:false,ready(){
      if(token!==generation||!cropper)return;
      if(savedCropData&&!detect){cropper.setData(savedCropData);}
      else if(face){const b=face.box;const h=Math.min(Math.max(b.height*2.4,b.width*2.2*4/3),img.naturalHeight,img.naturalWidth*4/3),w=h*3/4;const x=Math.max(0,Math.min(img.naturalWidth-w,b.x+b.width/2-w/2));const y=Math.max(0,Math.min(img.naturalHeight-h,b.y+b.height/2-h*0.39));cropper.setData({x,y,width:w,height:h});}
      cropReady=true;loading=false;updateControls();message(face?'ตรวจพบใบหน้าแล้ว สามารถปรับกรอบได้':'ปรับตำแหน่งหรือซูมภาพ แล้วกด Crop ภาพ');
    }});}catch(err){destroyCropper();cropper=nativeCropper(img,!detect?savedCropData:null,face);cropReady=true;loading=false;updateControls();message('โหมด Crop สำรอง · ปรับตำแหน่งแล้วกด Crop ภาพ');}
  }catch(e){if(token!==generation)return;resetPhoto();renderExisting();message('เปิดภาพไม่สำเร็จ','error');await dialog('error','เปิดภาพไม่สำเร็จ',e.message||'กรุณาเลือกรูป JPEG หรือ PNG');}
}
$('cropBtn').onclick=()=>{
  if(!cropper||!cropReady||busy||loading)return;
  const token=generation;loading=true;updateControls();
  try{
    savedCropData=cropper.getData();const canvas=cropper.getCroppedCanvas({width:600,height:800,fillColor:'#fff',imageSmoothingEnabled:true,imageSmoothingQuality:'high'});
    if(!canvas)throw new Error('ไม่สามารถสร้างภาพได้');
    const done=async blob=>{
      if(token!==generation)return;
      if(!blob){loading=false;updateControls();await dialog('error','Crop ไม่สำเร็จ','กรุณาลองใหม่');return;}
      croppedBlob=blob;destroyCropper();releaseUrl();currentUrl=URL.createObjectURL(blob);img.src=currentUrl;setPhotoVisible(true);$('photoBox').classList.add('final');loading=false;updateControls();message('✓ Crop สำเร็จ · 600 × 800 px','ok');
    };if(canvas.toBlob)canvas.toBlob(done,'image/jpeg',0.92);else{const bytes=atob(canvas.toDataURL('image/jpeg',0.92).split(',')[1]);const array=new Uint8Array(bytes.length);for(let i=0;i<bytes.length;i++)array[i]=bytes.charCodeAt(i);done(new Blob([array],{type:'image/jpeg'}));}
  }catch(e){loading=false;updateControls();dialog('error','Crop ไม่สำเร็จ',e.message);}
};
$('editBtn').onclick=()=>{if(originalFile&&!busy)openCrop(originalFile,false);};
$('clearBtn').onclick=()=>{if(!busy){resetPhoto();renderExisting();}};
function resetPhoto(){generation++;destroyCropper();releaseUrl();img.removeAttribute('src');setPhotoVisible(false);originalFile=null;croppedBlob=null;savedCropData=null;loading=false;$('camera').value=$('cameraRear').value=$('gallery').value='';message('ถ่ายภาพหรือเลือกรูปก่อนเริ่ม');updateControls();}
function readBase64(blob){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('ไม่สามารถอ่านไฟล์ภาพได้'));reader.readAsDataURL(blob);});}
form.addEventListener('submit',async e=>{
  e.preventDefault();if(busy||loading||!['student','admin'].includes(role))return;
  const directOnly=role==='admin'&&!!editing&&(e.submitter===$('saveExternalPhoto')||directUrlChanged());
  if(!directOnly&&!croppedBlob&&((role==='student'&&!(own&&own.alumni))||originalFile)){await dialog('warning','ยังไม่ได้ Crop ภาพ','กรุณาถ่ายภาพและ Crop ให้เรียบร้อย');return;}
  const data=role==='student'?own:{room:$('room').value,fullName:$('fullName').value.trim(),studentId:$('studentId').value,profile:readProfile()};if(!data||!authToken)return;
  if(!/^ม\.[1-6]\/[1-3]$/.test(data.room)||!data.fullName||/^[=+\-@]/.test(data.fullName)||!/^\d{5}$/.test(data.studentId)){await dialog('warning','ข้อมูลไม่ครบถ้วน','กรุณาตรวจสอบชั้นเรียน ชื่อ-นามสกุล และเลขประจำตัว 5 หลัก');return;}
  if(role==='admin'&&editing){
    const raw=$('externalPhotoUrl').value.trim();
    if(raw&&!safeLh3(raw)){await dialog('warning','ลิงก์รูปภาพไม่ถูกต้อง','กรุณาใช้ URL รูปภาพ HTTPS ที่ถูกต้อง ไม่มีชื่อผู้ใช้หรือรหัสผ่านใน URL');return;}
    // Explicit direct save, or a changed URL, always wins over a selected local file.
    if(directOnly)data.lh3Url=raw;
  }
  busy=true;updateControls();
  try{
    const wasEditing=!!editing;
    const password=wasEditing?await requestCrudPassword('ยืนยันการแก้ไขข้อมูล','กรุณากรอกรหัสผ่านก่อนบันทึกการแก้ไขหรือเปลี่ยนภาพ','บันทึกการแก้ไข'):null;
    if(wasEditing&&password===null)return;
    message(directOnly?'กำลังบันทึกลิงก์ลง Google Sheets...':'กำลังบันทึกภาพและข้อมูล...');
  if(window.Swal)Swal.fire({title:'กำลังบันทึกข้อมูล',text:directOnly?'บันทึก URL โดยตรงลง Google Sheets เท่านั้น':'กำลังส่งข้อมูลไปยัง Google Sheets และภาพ (ถ้ามี) ไปยัง Google Drive',allowOutsideClick:false,allowEscapeKey:false,showConfirmButton:false,didOpen:()=>Swal.showLoading()});
    const base64=!directOnly&&croppedBlob?await readBase64(croppedBlob):null;const res=role==='student'?(own.alumni?await rpc('saveAlumniProfile',{workLearn:$('workLearn').value.trim(),phone:$('alumniPhone').value.trim()},base64):await rpc('saveOwnPhoto',base64)):wasEditing?await rpc('updateStudent',studentKey(editing),data,base64,password):await rpc('createStudent',base64,data);
    if(!res||!res.success)throw new Error(res&&res.message||'ระบบไม่สามารถบันทึกข้อมูลได้');
    await dialog(res.warning?'warning':'success','บันทึกสำเร็จ!',`${data.fullName} · ${data.room}\nเลขประจำตัว ${data.studentId}\n${base64&&res.fileName?'ชื่อไฟล์ '+res.fileName+'\n':''}บันทึกลงชีต ${data.alumni?'old-'+data.graduationYear:data.room.replace('/','-')} แล้ว${res.warning?'\n'+res.warning:''}`);
    if(role==='student'){own=res.student;resetPhoto();if(own.alumni){$('workLearn').value=own.workLearn;$('alumniPhone').value=own.phone;message('✓ บันทึกข้อมูลศิษย์เก่าสำเร็จ','ok');loadOwnPhoto();}else{message('✓ บันทึกภาพสำเร็จ','ok');}showPage('dashboard');await loadOwnDashboard(false);return;}
    resetEditor();if(wasEditing){$('dashLevel').value=Number(data.room[2])<=3?'lower':'upper';fillRooms($('dashLevel').value,$('dashRoom'),false,data.room);$('search').value='';showPage('dashboard');loadDashboard(1);}else{$('level').value=Number(data.room[2])<=3?'lower':'upper';fillRooms($('level').value,$('room'),true,data.room);message('✓ บันทึกสำเร็จ พร้อมเพิ่มนักเรียนคนถัดไป','ok');}
  }catch(e){message('บันทึกไม่สำเร็จ กรุณาตรวจสอบแล้วลองใหม่','error');await dialog('error','บันทึกไม่สำเร็จ',e.message||String(e));}
  finally{busy=false;updateControls();}
});
async function refreshGuest(){try{const r=await rpc('getGuestTotal');$('guestTotal').textContent=Number(r.total).toLocaleString('th-TH');}catch(e){$('guestTotal').textContent='—';}}
// Direct LH3 display first; authenticated Drive fallback only if direct image cannot load.
function safeLh3(value){
  const url=typeof value==='string'?value.trim():'';
  if(!url||url.length>2048||/[\s<>"'\\\x00-\x1f\x7f]/.test(url))return '';
  const m=/^https:\/\/([a-z0-9.-]+)(?:[/?#][^\s]*)?$/i.exec(url);
  if(!m)return '';
  const host=m[1].toLowerCase();
  if(!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)||host.length>253||/\.(?:localhost|local|internal|lan|home|test|invalid|example|onion)$/.test(host))return '';
  return url;
}
function loadDirectPhoto(url){return new Promise(resolve=>{if(!url){resolve(null);return;}const image=new Image();image.referrerPolicy='no-referrer';let done=false;const finish=ok=>{if(done)return;done=true;clearTimeout(timer);image.onload=image.onerror=null;if(!ok)image.removeAttribute('src');resolve(ok?image:null);};const timer=setTimeout(()=>finish(false),7000);image.onload=()=>finish(true);image.onerror=()=>finish(false);image.src=url;});}
async function probePhoto(url){return !!(await loadDirectPhoto(url));}
// Test in the browser only; do not send the external URL to a server-side fetcher.
$('externalPhotoUrl').addEventListener('input',()=>{externalPhotoTest++;$('externalPhotoStatus').textContent='';updateControls();});
$('testExternalPhoto').onclick=async()=>{
  if(role!=='admin'||!editing||busy)return;
  const token=++externalPhotoTest,target=editing,url=safeLh3($('externalPhotoUrl').value),status=$('externalPhotoStatus');
  if(!url){status.textContent='กรุณากรอกลิงก์ภาพ HTTPS ที่ถูกต้อง';return;}
  status.textContent='กำลังทดสอบโหลดภาพ...';const start=performance.now();
  const ok=await probePhoto(url);
  if(token!==externalPhotoTest||target!==editing||role!=='admin')return;
  const elapsed=Math.round(performance.now()-start);
  status.textContent=ok?'โหลดภาพสำเร็จ · '+elapsed+' ms (อาจใช้ Cache ของเบราว์เซอร์)':'โหลดภาพไม่สำเร็จหรือหมดเวลารอ · '+elapsed+' ms';
};
async function resolvePhoto(lh3,fallback,current=()=>true){const direct=safeLh3(lh3);if(direct&&await probePhoto(direct))return current()?direct:null;return current()?await fallback():null;}
async function mountRecordPhoto(target,lh3,fallback,current){try{let el=await loadDirectPhoto(safeLh3(lh3));if(!current())return;if(!el){const url=await fallback();if(!current())return;if(!url){target.textContent='ยังไม่มีภาพ';return;}el=document.createElement('img');el.referrerPolicy='no-referrer';el.onerror=()=>{if(current())target.textContent='ไม่สามารถโหลดภาพ';};el.src=url;}el.alt='ภาพนักเรียน';target.replaceChildren(el);}catch(e){if(current())target.textContent='ไม่สามารถโหลดภาพ';}}
async function loadOwnPhoto(){if(!own||(!own.hasPhoto&&!own.lh3Url))return;const epoch=authEpoch,g=generation;try{const url=await resolvePhoto(own.lh3Url,()=>rpc('getOwnStudentPhoto'),()=>epoch===authEpoch&&g===generation&&role==='student');if(epoch!==authEpoch||g!==generation||originalFile||!own)return;if(url){img.referrerPolicy='no-referrer';img.src=url;setPhotoVisible(true);$('photoBox').classList.add('final');}}catch(e){if(epoch===authEpoch&&g===generation)message('โหลดภาพเดิมไม่ได้','error');}}
// Render the actual visible image (not a detached preflight image) and await its load.
let ownGeneration=0, ownPhotoAttempt=0;
function showOwnImage(target,url,current){return new Promise(resolve=>{
  if(!url||!current()){resolve(false);return;}
  const photo=document.createElement('img');photo.alt='ภาพโปรไฟล์นักเรียน';photo.referrerPolicy='no-referrer';photo.loading='eager';photo.decoding='async';
  let settled=false;const finish=ok=>{if(settled)return;settled=true;clearTimeout(timer);photo.onload=photo.onerror=null;resolve(ok&&current());};
  const timer=setTimeout(()=>finish(false),20000);
  photo.onload=()=>finish(photo.naturalWidth>0);photo.onerror=()=>finish(false);
  target.replaceChildren(photo);photo.src=url;
  if(photo.complete&&photo.naturalWidth>0)finish(true);
});}
async function loadOwnProfileImage(st,current){
  const attempt=++ownPhotoAttempt, valid=()=>current()&&attempt===ownPhotoAttempt;
  const target=$('ownDashPhoto'),status=$('ownStatus'),retry=$('retryOwnPhoto');
  const direct=safeLh3(st.lh3Url);retry.hidden=true;status.textContent='';target.textContent='กำลังโหลดภาพ…';
  if(direct&&await showOwnImage(target,direct,valid))return;
  if(!valid())return;
  // Older deployments may omit the H URL from getOwnProfile. Look up only this
  // student's exact ID in their own room/archive (never reuse another student's image).
  if(!direct&&st.photoLinkState===undefined){
    try{
      const room=st.alumni?'old-'+st.graduationYear:st.room;
      const data=await rpc('listStudents',room,String(st.studentId),1);
      if(!valid())return;
      const match=(data.students||[]).find(r=>String(r.studentId)===String(st.studentId)&&r.room===st.room);
      const link=safeLh3(match&&match.lh3Url);
      if(link){own.lh3Url=link;own.hasPhoto=true;if(await showOwnImage(target,link,valid))return;}
    }catch(e){}
  }
  if(!valid())return;
  target.textContent='กำลังโหลดภาพสำรอง…';
  let fallbackError=false;
  try{
    const url=await rpc('getOwnStudentPhoto');if(!valid())return;
    if(typeof url==='string'&&/^data:image\/(jpeg|png|gif|webp);base64,/i.test(url)&&await showOwnImage(target,url,valid))return;
  }catch(e){fallbackError=true;}
  if(!valid())return;
  target.textContent='ยังไม่มีภาพโปรไฟล์';
  status.textContent=(direct||safeLh3(own&&own.lh3Url))?'โหลดภาพจาก LH3 URL ไม่สำเร็จ และไม่มีภาพสำรองที่แสดงได้ กรุณาตรวจสิทธิ์หรือลิงก์ภาพ':st.photoLinkState==='invalid'?'คอลัมน์ H มีข้อมูลแต่ไม่พบ URL ภาพ HTTPS ที่ถูกต้อง':fallbackError?'โหลดภาพสำรองไม่สำเร็จ กรุณาลองอีกครั้ง':'ไม่พบลิงก์ภาพในคอลัมน์ H หรือภาพสำรอง กรุณาแจ้งผู้ดูแลระบบ';
  retry.hidden=false;
}
function clearOwnProfile(){ownGeneration++;ownPhotoAttempt++;roomSelectionGeneration++;$('ownDashPhoto').textContent='ยังไม่มีภาพ';$('villageOwnName').textContent='';$('ownStudentId').textContent='';$('ownStudentRoom').textContent='';$('ownStatus').textContent='';$('retryOwnPhoto').hidden=true;$('openOwnEditor').disabled=true;}
async function loadOwnDashboard(initial){
  if(role!=='student'||!authToken)return;
  const n=++ownGeneration,epoch=authEpoch,current=()=>n===ownGeneration&&epoch===authEpoch&&role==='student';
  $('openOwnEditor').disabled=true;$('retryOwnPhoto').hidden=true;$('ownStatus').textContent='กำลังโหลดข้อมูล...';
  try{
    const st=await rpc('getOwnProfile');if(!current())return;own=st;
    $('villageOwnName').textContent=st.fullName;
    $('ownStudentId').textContent='เลขประจำตัว '+st.studentId;
    $('ownStudentRoom').textContent='ชั้นเรียน '+st.room+(st.alumni?' · ศิษย์เก่าจบปี พ.ศ. '+st.graduationYear:'');
    const hasPhoto=!!safeLh3(st.lh3Url)||!!st.hasPhoto;
    $('openOwnEditor').textContent=st.alumni?'ปรับปรุงข้อมูล / เปลี่ยนภาพ':hasPhoto?'เปลี่ยนภาพ':'เพิ่มภาพ';
    $('roleLabel').textContent=st.alumni?'บัญชีศิษย์เก่า · จบปี '+st.graduationYear:'บัญชีนักเรียน';$('studentAccountBtn').textContent=$('roleLabel').textContent;$('ownStatus').textContent='';$('openOwnEditor').disabled=false;
    loadOwnProfileImage(st,current);
    $('dashboardPage').hidden=false;
    if(initial||!$('dashRoom').value){const level=st.alumni?'alumni':Number(st.room[2])<=3?'lower':'upper';$('dashLevel').value=level;$('search').value='';await selectDirectoryLevel(level,st.alumni?'old-'+st.graduationYear:st.room);}
    else await loadDashboard(dashPage);
  }catch(e){if(current()){$('ownStatus').textContent=e.message||'โหลดข้อมูลไม่สำเร็จ';$('retryOwnPhoto').hidden=false;}}
}
$('retryOwnPhoto').onclick=()=>{if(role==='student'&&!busy)loadOwnDashboard(false);};
$('openOwnEditor').onclick=()=>{if(role!=='student'||busy||!own)return;$('confirmTitle').textContent=own.alumni?'ต้องการปรับปรุงข้อมูลหรือเปลี่ยนภาพหรือไม่':'ต้องการเปลี่ยนภาพหรือไม่';showPage('confirm');};
$('backVillage').onclick=async()=>{if(role!=='student'||busy||loading)return;if(originalFile&&!await confirmAction('กลับสู่ทำเนียบ?','ภาพที่ยังไม่บันทึกจะถูกยกเลิก','กลับสู่ทำเนียบ'))return;resetPhoto();showPage('dashboard');loadOwnDashboard(false);};
let prefixPlan=null;
function clearPrefixPlan(){prefixPlan=null;$('applyPrefix').disabled=true;$('prefixResults').hidden=true;$('prefixRows').replaceChildren();$('prefixReviewRows').replaceChildren();$('prefixTotals').textContent='';$('prefixStatus').textContent='';}
function prefixThaiDate(iso){const [y,m,d]=String(iso).split('-');return y&&m&&d?d+'/'+m+'/'+(Number(y)+543):'—';}
function prefixRow(target,values){const tr=document.createElement('tr');for(const val of values){const td=document.createElement('td');td.textContent=val;tr.append(td);}target.append(tr);}
function displayPrefixPlan(p){
  $('prefixTotals').textContent='ม.2–ม.3 (6 ห้อง) · ข้อมูล ณ '+prefixThaiDate(p.date)+' · ตรวจสอบ '+p.scanned+' คน · ต้องปรับ '+p.changes.length+' คน · อายุไม่ถึง 15 ปี '+p.under15+' คน · ไม่ต้องปรับ '+p.unchanged+' คน · ต้องตรวจสอบ '+p.review.length+' คน';
  for(const x of p.changes)prefixRow($('prefixRows'),[x.room+' / '+x.studentId,prefixThaiDate(x.birth)+' · '+x.age+' ปี',x.oldName,x.newName]);
  if(!p.changes.length)prefixRow($('prefixRows'),['—','—','ไม่มีรายการที่ต้องปรับ','—']);
  for(const x of p.review)prefixRow($('prefixReviewRows'),[x.room+' / '+x.studentId+' (แถว '+x.row+')',x.fullName,x.reason]);
  $('prefixReviewSection').hidden=!p.review.length;$('prefixResults').hidden=false;
}
$('navPrefix').onclick=async()=>{if(role!=='admin'||busy||dashBusy)return;if(!$('editorPage').hidden&&!await leaveEditor())return;resetEditor();clearPrefixPlan();showPage('prefix');};
$('previewPrefix').onclick=async()=>{
  if(role!=='admin'||busy||dashBusy||$('prefixPage').hidden)return;
  clearPrefixPlan();busy=true;updateControls();$('previewPrefix').disabled=true;$('prefixStatus').textContent='กำลังตรวจสอบวันเกิด ม.2–ม.3 ทั้ง 6 ห้อง…';
  try{const p=await rpc('previewPrefixUpdate');prefixPlan=p;displayPrefixPlan(p);$('prefixStatus').textContent=p.changes.length?'ตรวจสอบเรียบร้อย ยังไม่ได้บันทึกข้อมูล':'ไม่มีรายชื่อที่ต้องปรับในขณะนี้';}
  catch(e){$('prefixStatus').textContent=e.message;}
  finally{busy=false;updateControls();$('previewPrefix').disabled=false;$('applyPrefix').disabled=!prefixPlan||!prefixPlan.changes.length;}
};
$('applyPrefix').onclick=async()=>{
  if(role!=='admin'||busy||dashBusy||!prefixPlan||!prefixPlan.changes.length||$('prefixPage').hidden)return;
  const p=prefixPlan;busy=true;updateControls();$('previewPrefix').disabled=$('applyPrefix').disabled=true;
  try{
    if(!await confirmAction('ยืนยันปรับคำนำหน้า','ปรับ '+p.changes.length+' คน ตามรายการที่ตรวจสอบแล้ว สำรองข้อมูลก่อนดำเนินการ','ยืนยันปรับคำนำหน้า'))return;
    const password=await requestCrudPassword('ยืนยันรหัสผู้ดูแล','ปรับคำนำหน้า '+p.changes.length+' คน','บันทึก');if(password===null)return;
    $('prefixStatus').textContent='กำลังบันทึก กรุณาอย่าปิดหน้าเว็บ';
    const result=await rpc('applyPrefixUpdate',p.plan,password);clearPrefixPlan();$('prefixStatus').textContent='ปรับคำนำหน้าสำเร็จ '+result.updated+' คน'+(result.review?' · ต้องตรวจสอบเอง '+result.review+' คน':'');
    await dialog('success','ปรับคำนำหน้าสำเร็จ',result.updated+' คน · ตรวจสอบรายชื่ออีกครั้งได้');
  }catch(e){clearPrefixPlan();$('prefixStatus').textContent=e.message+' — กรุณาตรวจสอบรายชื่อใหม่ก่อนลองอีกครั้ง';}
  finally{busy=false;updateControls();$('previewPrefix').disabled=false;$('applyPrefix').disabled=!prefixPlan||!prefixPlan.changes.length;}
};

let rolloverPlan=null;
$('navRollover').onclick=async()=>{if(role!=='admin'||busy||dashBusy)return;if(!$('editorPage').hidden&&!await leaveEditor())return;resetEditor();showPage('rollover');};
$('gradYear').oninput=()=>{rolloverPlan=null;$('doRollover').disabled=true;$('rolloverCounts').replaceChildren();};
$('previewRollover').onclick=async()=>{if(role!=='admin'||busy||dashBusy)return;dashBusy=true;$('previewRollover').disabled=true;$('doRollover').disabled=true;rolloverPlan=null;$('rolloverCounts').replaceChildren();try{const year=$('gradYear').value.trim(),p=await rpc('previewRollover',year);if($('gradYear').value.trim()!==year)return;rolloverPlan=p;const lines=document.createElement('p');lines.textContent='เลื่อนชั้น '+p.promoted+' คน · จบ ม.6 '+p.graduated+' คน · สร้าง old-'+p.year;$('rolloverCounts').append(lines);for(const x of p.counts){const d=document.createElement('div');d.textContent=x.room+' : '+x.count+' คน';$('rolloverCounts').append(d);}$('rolloverStatus').textContent='ตรวจสอบเรียบร้อย';$('doRollover').disabled=false;}catch(e){$('rolloverStatus').textContent=e.message;}finally{dashBusy=false;$('previewRollover').disabled=false;}};
$('doRollover').onclick=async()=>{if(role!=='admin'||busy||dashBusy||!rolloverPlan)return;const year=rolloverPlan.year;if(!await confirmAction('ยืนยันเลื่อนชั้น '+year,'สำรองข้อมูลแล้วหรือไม่? ระบบจะย้ายห้องทั้งหมดและรวมผู้จบ ม.6 ไป old-'+year,'ดำเนินการ'))return;const phrase=prompt('พิมพ์ เลื่อนชั้น '+year+' เพื่อยืนยัน');if(phrase!=='เลื่อนชั้น '+year)return;const pin=await requestCrudPassword('ยืนยันรหัสผู้ดูแล','เลื่อนชั้นประจำปี '+year,'เลื่อนชั้น');if(pin===null)return;busy=true;updateControls();$('doRollover').disabled=true;$('previewRollover').disabled=true;$('gradYear').disabled=true;$('rolloverStatus').textContent='กำลังเลื่อนชั้น กรุณาอย่าปิดหน้าเว็บ';try{const r=await rpc('promoteSchoolYear',year,pin,phrase);rolloverPlan=null;$('rolloverCounts').replaceChildren();$('rolloverStatus').textContent='สำเร็จ '+r.archive;$('onlyM1').checked=true;$('importLevel').value='lower';fillRooms('lower',$('importRoom'),false,'ม.1/1');await dialog(r.thumbnailWarnings?'warning':'success','เลื่อนชั้นสำเร็จ','เลื่อน '+r.promoted+' คน · จบ '+r.graduated+' คน'+(r.thumbnailWarnings?' · ภาพตัวอย่างที่สร้างไม่สำเร็จ '+r.thumbnailWarnings+' รูป (File ID เดิมยังอยู่)':''));showPage('import');refreshGuest();}catch(e){$('rolloverStatus').textContent=e.message;await dialog('error','เลื่อนชั้นไม่สำเร็จ',e.message);}finally{busy=false;rolloverPlan=null;$('previewRollover').disabled=false;$('gradYear').disabled=false;updateControls();}};
updateControls();
refreshGuest();
window.ptnReady=true;
$('loginBtn').disabled=false;
$('accessMessage').textContent='';
if (!window.PTN_API.configured()) {
  $('loginBtn').disabled=true;
  $('accessMessage').textContent=window.PTN_API.configError();
}else{restoreSession();}
})();
