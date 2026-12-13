/* PTN V7.0 HTTP transport. No Google iframe, no google.script.run. */
(function () {
  'use strict';
  // Read current config rather than retaining an empty or stale object.
  function settingsNow() { return window.PTN_CONFIG; }
  function configError() {
    const settings = settingsNow();
    if (!settings || typeof settings !== 'object') return 'ไม่พบ PTN_CONFIG — ตรวจว่า config.js อยู่โฟลเดอร์เดียวกับ index.html และโหลดได้';
    if (typeof settings.API_URL !== 'string' || !settings.API_URL.trim()) return 'config.js ไม่มีค่า API_URL';
    if (settings.API_URL.includes('REPLACE_WITH_')) return 'config.js ยังเป็น URL ตัวอย่าง กรุณาใส่ URL /exec จริง และตรวจไฟล์ที่เผยแพร่บน GitHub Pages';
    let u;
    try { u = new URL(settings.API_URL.trim()); } catch (_) { return 'API_URL ไม่ใช่ URL ที่ถูกต้อง'; }
    if (u.protocol !== 'https:' || u.username || u.password) return 'API_URL ต้องเป็น HTTPS และไม่มีชื่อผู้ใช้หรือรหัสผ่านใน URL';
    if (u.search || u.hash) return 'API_URL ต้องไม่มี ? หรือ # ต่อท้าย';
    if (u.hostname === 'script.google.com' && !/^\/macros\/s\/[^/]+\/exec$/.test(u.pathname)) return 'กรุณาใช้ URL Web App จาก Deploy ที่ลงท้ายด้วย /exec';
    if (settings.API_VERSION !== '7.0') return 'API_VERSION ใน config.js ต้องเป็น 7.0 ให้ตรงกับ Backend';
    return '';
  }
  function configured() { return !configError(); }
  async function call(action, args) {
    const issue=configError();
    if (issue) throw new Error(issue);
    const settings=settingsNow();
    let response;
    try {
      // A simple CORS request; JSON is encoded as text/plain to avoid OPTIONS preflight.
      // Never use no-cors: the opaque response cannot be read.
      response = await fetch(settings.API_URL.trim(), {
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
  window.PTN_API=Object.freeze({configured,configError,call});
})();
