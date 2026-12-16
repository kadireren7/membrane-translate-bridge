/*
 * translate.js configuration for the MEMBRANE Translation Bridge.
 * Verified against translate.js 4.2.1.20261212 (xnx3/translate 93d61fe1).
 *
 * window.BRIDGE_DEMO = { url: 'http://127.0.0.1:8643/', apiKey: '<local test key>' }
 * is provided by serve.mjs. In your own page, set these values directly.
 */
(function () {
  'use strict';
  var bridge = window.BRIDGE_DEMO;

  // 1. Turn off auxiliary requests the bridge does not implement. These must
  //    be set BEFORE setHost(): setHost() immediately runs the multi-host
  //    speed test (connectTest.json) and schedules a version check (init.json).
  translate.request.api.connectTest = '';
  translate.request.api.init = '';

  // 2. Use the bridge as the only translation host. setHost() also selects
  //    the 'translate.service' channel and clears any host list cached in
  //    localStorage, so the default cloud hosts are never used.
  translate.request.setHost(bridge.url);

  // 3. Authenticate every bridge request (translate.json and language.json).
  translate.request.appendHeaders = { Authorization: 'Bearer ' + bridge.apiKey };

  // 4. The page is written in English; translate.js detects each text's
  //    language locally and sends it as `from`.
  translate.language.setLocal('english');

  // 5. This page has its own buttons instead of translate.js's <select>.
  //    (If you keep the select, it loads its list from the bridge's
  //    /language.json.)
  translate.selectLanguageTag.show = false;

  translate.execute();

  var status = document.getElementById('status');
  var buttons = document.querySelectorAll('button[data-lang]');
  for (var i = 0; i < buttons.length; i++) {
    buttons[i].addEventListener('click', function (event) {
      var lang = event.currentTarget.getAttribute('data-lang');
      status.textContent = 'Translating to ' + lang + '...';
      translate.changeLanguage(lang);
      status.textContent = 'Requested: ' + lang + ' (failed requests leave the original text in place)';
    });
  }
  document.getElementById('restore').addEventListener('click', function () {
    // Back to the original page language: translate.reset() restores the
    // original text of every translated node.
    translate.storage.set('to', '');
    translate.to = '';
    translate.reset();
    status.textContent = 'Original (English)';
  });
})();
