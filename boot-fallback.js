/* Если JS не поднялся (битый SW-кэш) — кнопка обновить вместо вечной заставки.
   Отдельный файл (а не inline в index.html), потому что CSP script-src 'self'
   блокирует встроенные скрипты и обработчики onclick. */
;(function () {
  setTimeout(function () {
    try {
      if (window.__RASP_BOOTED__) return
      var app = document.getElementById('app')
      var splash = document.getElementById('boot-splash')
      if (!app || !splash) return
      splash.remove()
      app.innerHTML =
        '<div style="padding:48px 20px;text-align:center;font-family:system-ui,sans-serif">' +
        '<p style="margin:0 0 16px">Не загрузилось. Нажмите «Обновить».</p>' +
        '<button type="button" id="boot-reload-btn" style="font-size:16px;padding:10px 20px;border-radius:10px;border:0;background:#1a1a1a;color:#fff">Обновить</button>' +
        '</div>'
      var btn = document.getElementById('boot-reload-btn')
      if (btn) {
        btn.addEventListener('click', function () {
          location.reload()
        })
      }
    } catch (e) {}
  }, 7000)
})()
