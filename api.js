/* PTN V7.0 HTTP transport. No Google iframe, no google.script.run. */
(function () {
  'use strict';
  const settings = window.PTN_CONFIG || {};
  function configured() {
    try {
      const u = new URL(settings.API_URL);
      return u.protocol === 'https:' && !u.username && !u.password && !u.hash && !u.search && !u.href.includes('REPLACE_WITH_');
    } catch (_) { return false; }
  }
  async function call(action, args) {
    if (!configured()) throw new Error('กรุณาตั้ง API_URL ในไฟล์ config.js');
    let response;
    try {
      // A simple CORS request; JSON is encoded as text/plain to avoid OPTIONS preflight.
      // Never use no-cors: the opaque response cannot be read.
      response = await fetch(settings.API_URL, {
        method:'POST', mode:'cors', credentials:'omit', redirect:'follow',
        cache:'no-store', referrerPolicy:'no-referrer',
        headers:{'Content-Type':'text/plain;charset=UTF-8'},
        body:JSON.stringify({version:settings.API_VERSION, action, args})
      });
    } catch (_) {
      throw new Error('เชื่อมต่อ GAS API ไม่สำเร็จ (เครือข่าย / CORS / สิทธิ์ Deploy) กรุณาตรวจ URL /exec และสิทธิ์การเข้าถึง หากเป็นคำสั่งบันทึกให้ตรวจข้อมูลก่อนลองใหม่');
    }
    if (!response.ok) throw new Error('GAS API ตอบ HTTP '+response.status+' กรุณาตรวจ Deployment');
    let envelope;
    try { envelope=await response.json(); }
    catch (_) { throw new Error('GAS API ไม่ได้ส่ง JSON กลับมา กรุณาตรวจ URL /exec และ Deploy Api.gs รุ่น V7.0'); }
    if (!envelope || envelope.version!==settings.API_VERSION || typeof envelope.ok!=='boolean') throw new Error('Frontend และ GAS API คนละรุ่น กรุณา Deploy V7.0');
    if (!envelope.ok) throw new Error(envelope.error || 'ดำเนินการไม่สำเร็จ');
    return envelope.data;
  }
  window.PTN_API=Object.freeze({configured,call});
})();
