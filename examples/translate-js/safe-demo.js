/*
 * Minimal text-only adapter: collects only elements marked data-translate,
 * sends their text to the bridge, and applies results with textContent.
 */
(function () {
  'use strict';
  var bridge = window.BRIDGE_DEMO;
  var nodes = Array.prototype.slice.call(document.querySelectorAll('[data-translate]'));
  var originals = nodes.map(function (n) { return n.textContent; });
  var status = document.getElementById('status');

  function restore() {
    nodes.forEach(function (n, i) { n.textContent = originals[i]; });
  }

  document.getElementById('restore').addEventListener('click', function () {
    restore();
    status.textContent = 'Original restored';
  });

  document.getElementById('go').addEventListener('click', function () {
    var to = document.getElementById('to').value;
    status.textContent = 'Translating...';
    var body = 'from=english&to=' + encodeURIComponent(to) +
      '&text=' + encodeURIComponent(JSON.stringify(originals));
    fetch(bridge.url + 'translate.json', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': 'Bearer ' + bridge.apiKey
      },
      body: body
    }).then(function (res) {
      return res.json().then(function (json) { return { ok: res.ok, json: json }; });
    }).then(function (r) {
      var j = r.json;
      var valid = r.ok && j && j.result === 1 && Array.isArray(j.text) && j.text.length === nodes.length &&
        j.text.every(function (t) { return typeof t === 'string'; });
      if (!valid) {
        status.textContent = 'Failed (' + (j && j.code ? j.code : 'error') + '): original text kept';
        return;
      }
      nodes.forEach(function (n, i) { n.textContent = j.text[i]; }); // text only, never innerHTML
      status.textContent = 'Translated to ' + j.to;
    }).catch(function () {
      status.textContent = 'Network error: original text kept';
    });
  });
})();
