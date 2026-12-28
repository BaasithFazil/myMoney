export function mountShell() {
  // Static markup only. No application records or user input enter this template.
  const template = document.createElement("template");
  template.innerHTML = `
<section class="gate-panel">
<img width="64" height="64" alt="" src="./icons/apple-touch-icon.png">
<span class="eyebrow">MYMONEY</span>
<h1 id="gateTitle" tabindex="-1">MyMoney</h1>
<p id="gateStatus" role="status">Checking device settings…</p>
<form id="unlockForm" hidden autocomplete="off">
<label>Six-digit PIN<input id="unlockPin" type="password" pattern="[0-9]{6}" maxlength="6" inputmode="numeric" autocomplete="off" required></label>
<label id="pinAgain">Confirm PIN<input id="confirmPin" type="password" pattern="[0-9]{6}" maxlength="6" inputmode="numeric" autocomplete="new-password"></label>
<p id="unlockError" role="alert"></p>
<button class="primary-button" id="unlockButton">Unlock</button>
<button id="usePasskey" type="button" hidden>Use Face ID or passkey</button>
</form>
</section>`;
  document
    .getElementById("gate")
    .replaceChildren(template.content.cloneNode(true));
  template.innerHTML = `
<div class="device-bar" role="group" aria-label="Device controls">
<a href="settings.html">Security &amp; app</a>
<button id="privacyToggle" type="button">Hide amounts</button>
<button id="lockNow" type="button">Lock</button>
</div>
<p id="deviceError" role="alert" hidden></p>
<div id="updateNotice" role="status" hidden>App update ready. <button id="updateApp">Reload to update</button></div>`;
  document.querySelector("main header").after(template.content.cloneNode(true));
}
