window.ptnReady=false;
document.addEventListener('submit', event=>event.preventDefault(), true);
window.addEventListener('error', event=>{
  if(window.ptnReady || !event.message)return;
  const status=document.getElementById('accessMessage');
  if(status) status.textContent='ไม่สามารถเริ่มระบบได้: '+event.message;
});
