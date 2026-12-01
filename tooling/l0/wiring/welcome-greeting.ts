// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/welcome-greeting.ts
// (desktop detection, greeting and empty-chat count); this file owns DOM classes,
// the MutationObserver and the click handlers.
(function(){
  var html = document.documentElement;
  try { if (wgrIsDesktop((window.hostApi.service("tauriSvc") ? window.hostApi.service("tauriSvc").presence() : { tauri: false, internals: false, isTauri: false, metadata: false }), navigator.userAgent, location.protocol, location.hostname)) html.classList.add('is-desktop'); } catch (e) { swallow("wiring.welcome-greeting", e); }
  var wrap = document.getElementById('ownchatWelcome');
  var chat = document.getElementById('chat');
  if (!wrap || !chat) return;
  try { var g = wgrGreeting(new Date().getHours()); var ge = document.getElementById('owGreeting'); if (ge) ge.textContent = g; } catch (e) { swallow("wiring.welcome-greeting", e); }
  function refresh(){
    var kids = chat.children;
    var ids = [];
    for (var i = 0; i < kids.length; i++) ids.push(kids[i].id);
    html.classList.toggle('chat-empty', wgrIsEmpty(wgrChatCount(ids)));
  }
  try { new MutationObserver(refresh).observe(chat, { childList: true }); } catch (e) { swallow("wiring.welcome-greeting", e); }
  refresh(); setTimeout(refresh, 400); setTimeout(refresh, 1500);
  wrap.addEventListener('click', function(e){
    var target = e.target; if (!(target instanceof Element)) return;
    var card = target.closest('.ow-card'); if (!card) return;
    var p = card.getAttribute('data-prompt') || '';
    var ta = document.getElementById('msg');
    if (ta instanceof HTMLTextAreaElement) { ta.value = p; ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus(); }
  });
  var cb = document.getElementById('owCloseBtn');
  if (cb) cb.addEventListener('click', function(){ try { localStorage.setItem('cfw_welcome_dismissed_v1', '1'); } catch (e) { swallow("wiring.welcome-greeting", e); } html.classList.add('welcome-dismissed'); });
})();

import type * as UiWelcomeGreeting from "../../../services/ui/welcome-greeting.ts";
declare const wgrChatCount: typeof UiWelcomeGreeting.wgrChatCount;
declare const wgrGreeting: typeof UiWelcomeGreeting.wgrGreeting;
declare const wgrIsDesktop: typeof UiWelcomeGreeting.wgrIsDesktop;
declare const wgrIsEmpty: typeof UiWelcomeGreeting.wgrIsEmpty;
export type {};
