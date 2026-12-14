(function () {
  var PING_MS = 5 * 60 * 1000;
  var lastPing = 0;
  var pending = false;

  function ping() {
    var now = Date.now();
    if (pending || now - lastPing < PING_MS) return;
    pending = true;
    lastPing = now;
    fetch('/api/profile', { credentials: 'same-origin' })
      .catch(function () {})
      .then(function () {
        pending = false;
      });
  }

  function onActivity() {
    ping();
  }

  ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(function (eventName) {
    document.addEventListener(eventName, onActivity, { passive: true, capture: true });
  });
}());
