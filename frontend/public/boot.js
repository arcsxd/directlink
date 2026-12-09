/* DirectLink boot guard: if the app bundle fails to load or crashes before it
 * mounts, show the reason instead of an empty screen. Plain script (no module)
 * so it runs even where the main bundle cannot. */
(function () {
  var shown = false;
  function show(msg) {
    var el = document.getElementById('dl-boot');
    if (!el || shown) return;
    shown = true;
    el.innerHTML = '';
    var h = document.createElement('div');
    h.style.cssText = 'font-weight:600;font-size:18px;color:#e5484d';
    h.textContent = 'O DirectLink não conseguiu iniciar';
    var p = document.createElement('div');
    p.style.cssText = 'max-width:340px;word-break:break-word;color:#8a909c';
    p.textContent = msg;
    var b = document.createElement('button');
    b.textContent = 'Recarregar';
    b.style.cssText = 'margin-top:8px;padding:12px 20px;border:0;border-radius:16px;background:#2f6bff;color:#fff;font:600 15px -apple-system,system-ui,sans-serif';
    b.onclick = function () { location.reload(); };
    el.appendChild(h);
    el.appendChild(p);
    el.appendChild(b);
  }
  window.addEventListener('error', function (e) {
    show((e && (e.message || (e.target && e.target.src && 'Falha ao carregar ' + e.target.src))) || 'Erro desconhecido');
  }, true);
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    show((r && (r.message || String(r))) || 'Erro desconhecido');
  });
  setTimeout(function () {
    show('O app não carregou em 15 s. Verifique a conexão e toque em Recarregar.');
  }, 15000);
  window.__dlBooted = function () {
    shown = true;
    var el = document.getElementById('dl-boot');
    if (el) el.remove();
  };
})();
