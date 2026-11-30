(function () {
  "use strict";

  const DB_NAME = "SocietyERP_M3_PWA";
  const DB_VERSION = 2;
  const SERVER_KEY = "societyerp_server_url";

  let db = null;
  let session = null;
  let splitLegs = [];
  let lastSavedPromiseMsg = { phone: "", text: "", pledgeKey: "" };
  let lastSavedReceiptMsg = { phone: "", text: "" };

  // Register Service Worker only on HTTP(S) web hosting (not needed inside native APK WebViewAssetLoader)
  if ("serviceWorker" in navigator && location.hostname !== "appassets.androidplatform.net" && location.protocol.startsWith("http")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    });
  }

  function getServerBase() {
    const saved = (localStorage.getItem(SERVER_KEY) || "").trim().replace(/\/+$/, "");
    if (saved) return saved;
    if (location.protocol.startsWith("http") && location.hostname !== "appassets.androidplatform.net") {
      return location.origin.replace(/\/+$/, "");
    }
    return "http://192.168.29.190:8000";
  }

  function setServerBase(url) {
    const clean = (url || "").trim().replace(/\/+$/, "");
    if (clean) localStorage.setItem(SERVER_KEY, clean);
    const a = document.getElementById("cfgServerUrlLogin");
    const b = document.getElementById("cfgServerUrlSettings");
    if (a) a.value = getServerBase();
    if (b) b.value = getServerBase();
  }

  function apiUrl(path) {
    return getServerBase() + path;
  }

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta", { keyPath: "key" });
        if (!d.objectStoreNames.contains("receipts")) d.createObjectStore("receipts", { keyPath: "offline_client_uuid" });
        if (!d.objectStoreNames.contains("offline_pledges")) d.createObjectStore("offline_pledges", { keyPath: "offline_pledge_uuid" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function idbPut(storeName, value) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function idbGet(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function idbGetAll(storeName) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  function genUUID() {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
    return "off-" + Date.now() + "-" + Math.random().toString(16).slice(2, 10);
  }

  function cleanPhoneIndia(phone) {
    let digits = String(phone || "").replace(/\D/g, "").replace(/^0+/, "");
    if (digits.length === 10) return "91" + digits;
    return digits;
  }

  function dispatchWhatsApp(phone, text) {
    const e164 = cleanPhoneIndia(phone);
    if (!e164) {
      alert("No donor mobile number available for WhatsApp.");
      return;
    }
    if (window.AndroidBridge && typeof window.AndroidBridge.openWhatsApp === "function") {
      window.AndroidBridge.openWhatsApp(e164, text);
      return;
    }
    // Use api.whatsapp.com/send (most reliable across Android Chrome & iOS Safari)
    const url = `https://api.whatsapp.com/send?phone=${e164}&text=${encodeURIComponent(text)}`;
    window.location.href = url;
  }

  function dispatchSms(phone, text) {
    const e164 = cleanPhoneIndia(phone);
    if (!e164) {
      alert("No donor mobile number available for SMS.");
      return;
    }
    if (window.AndroidBridge && typeof window.AndroidBridge.openSms === "function") {
      window.AndroidBridge.openSms("+" + e164, text);
      return;
    }
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const sep = isIOS ? "&" : "?";
    window.location.href = `sms:+${e164}${sep}body=${encodeURIComponent(text)}`;
  }

  async function dispatchNativeShare(text) {
    if (window.AndroidBridge && typeof window.AndroidBridge.shareText === "function") {
      window.AndroidBridge.shareText(text);
      return;
    }
    if (navigator.share) {
      try {
        await navigator.share({ title: "SocietyERP Donation Receipt", text });
        return;
      } catch (_) {}
    }
    copyToClipboard(text);
  }

  function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => alert("Message copied! Paste into WhatsApp or SMS.")).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); alert("Message copied!"); } catch (_) {}
    document.body.removeChild(ta);
  }

  function updateNetBadge() {
    const el = document.getElementById("netBadge");
    if (navigator.onLine) {
      el.textContent = "ONLINE";
      el.className = "badge online";
    } else {
      el.textContent = "OFFLINE OK";
      el.className = "badge offline";
    }
  }
  window.addEventListener("online", updateNetBadge);
  window.addEventListener("offline", updateNetBadge);

  function showStatus(elId, msg, isErr) {
    const el = document.getElementById(elId);
    el.textContent = msg;
    el.className = "status-msg " + (isErr ? "status-err" : "status-ok");
    el.classList.remove("hidden");
  }

  function getActiveGateway(code) {
    const gws = (session && session.payment_gateways) || [];
    if (code) return gws.find((g) => g.code === code) || null;
    return gws.find((g) => g.gateway_type === "UPI_QR" && g.is_default) || gws.find((g) => g.gateway_type === "UPI_QR") || null;
  }

  function buildUpiUri(amount, ref, donorName, gwCode) {
    const gw = getActiveGateway(gwCode);
    const vpa = (gw && gw.upi_vpa) || (session.society && session.society.upi_vpa) || "societyerp@sbi";
    const payee = (gw && gw.upi_payee_name) || (session.society && session.society.upi_payee_name) || "Charitable Society";
    const pa = encodeURIComponent(vpa);
    const pn = encodeURIComponent(payee);
    const am = Number(amount).toFixed(2);
    const tn = encodeURIComponent(`Donation ${ref}${donorName ? " - " + donorName.slice(0, 22) : ""}`);
    const tr = encodeURIComponent(ref.replace(/[^A-Za-z0-9-]/g, "").slice(0, 35));
    let uri = `upi://pay?pa=${pa}&pn=${pn}&am=${am}&cu=INR&tn=${tn}&tr=${tr}`;
    if (gw && gw.merchant_category_code) uri += `&mc=${encodeURIComponent(gw.merchant_category_code)}`;
    return { uri, vpa, payee };
  }

  async function getCombinedPledges() {
    const srv = ((session && session.open_pledges) || []).map((p) => ({
      key: "SRV:" + p.id,
      pledge_id: p.id,
      offline_pledge_uuid: null,
      pledge_no: p.pledge_no,
      donor_id: p.donor_id,
      donor_name: ((session.donors || []).find((d) => d.id === p.donor_id) || {}).full_name || ("Donor#" + p.donor_id),
      donor_phone: ((session.donors || []).find((d) => d.id === p.donor_id) || {}).phone || "",
      campaign_id: p.campaign_id,
      pledged_amount: Number(p.pledged_amount),
      collected_amount: Number(p.collected_amount),
      balance_amount: Number(p.balance_amount),
      due_date: p.due_date,
      status: p.status,
      synced: true,
    }));
    const offAll = await idbGetAll("offline_pledges");
    const off = offAll.map((p) => ({
      key: "OFF:" + p.offline_pledge_uuid,
      pledge_id: p.server_pledge_id || null,
      offline_pledge_uuid: p.offline_pledge_uuid,
      pledge_no: p.official_pledge_no || p.offline_temp_pledge_no,
      donor_id: p.donor_id || null,
      donor_name: p.donor_display_name,
      donor_phone: p.donor_phone_display || "",
      campaign_id: p.campaign_id,
      pledged_amount: Number(p.pledged_amount),
      collected_amount: Number(p.collected_amount || 0),
      balance_amount: Math.max(0, Number(p.pledged_amount) - Number(p.collected_amount || 0)),
      due_date: p.due_date || "",
      status: p.synced ? "SYNCED" : "OFFLINE PROMISE",
      synced: !!p.synced,
    }));
    return off.concat(srv);
  }

  let cachedCombinedPledges = [];

  function findSelectedPledge() {
    const key = document.getElementById("selPledge").value;
    return cachedCombinedPledges.find((p) => p.key === key) || null;
  }

  function updateDifferencePill() {
    const pledge = findSelectedPledge();
    const collectedNow = Math.max(0, Number(document.getElementById("inpAmount").value) || 0);
    const rawProm = Number(document.getElementById("inpPromised").value);
    const promised = rawProm > 0 ? rawProm : collectedNow;
    const prior = pledge ? pledge.collected_amount : 0;
    const diff = Math.max(0, promised - (prior + collectedNow));

    const pill = document.getElementById("diffPill");
    const txt = document.getElementById("diffAmountText");
    if (diff > 0.005) {
      pill.className = "diff-pill due";
      txt.textContent = `INR ${diff.toFixed(2)} (Balance Due)`;
    } else {
      pill.className = "diff-pill settled";
      txt.textContent = "INR 0.00 (Settled)";
    }
  }

  function renderBankInfoBox() {
    const box = document.getElementById("bankDetailsBox");
    const isSplit = document.getElementById("chkSplitMode").checked;
    const mode = isSplit ? document.getElementById("spMode").value : document.getElementById("selMode").value;
    const gwCode = isSplit ? document.getElementById("spGateway").value : document.getElementById("selGateway").value;
    const gw = getActiveGateway(gwCode);
    const defBank = ((session && session.bank_accounts) || []).find((b) => b.is_default) || ((session && session.bank_accounts) || [])[0];

    if (mode === "CASH") {
      box.classList.add("hidden");
      return;
    }

    const bankName = (gw && gw.bank_name) || (defBank && defBank.bank_name) || "";
    const holder = (gw && gw.account_holder_name) || (defBank && defBank.account_holder_name) || (session.society && session.society.name) || "";
    const acct = (gw && gw.account_number) || (defBank && defBank.account_number) || "";
    const ifsc = (gw && gw.ifsc_code) || (defBank && defBank.ifsc_code) || "";
    const vpa = (gw && gw.upi_vpa) || (defBank && defBank.upi_id) || (session.society && session.society.upi_vpa) || "";
    const link = (gw && gw.payment_link_base_url) || "";

    if (!bankName && !vpa) {
      box.classList.add("hidden");
      return;
    }

    const shareTxt = [
      `Bank / Payment Details — ${holder}`,
      bankName ? `Bank: ${bankName}` : "",
      acct ? `Account No: ${acct}` : "",
      ifsc ? `IFSC: ${ifsc}` : "",
      vpa ? `UPI ID: ${vpa}` : "",
      link ? `Payment Link: ${link}` : "",
    ].filter(Boolean).join("\n");

    box.innerHTML =
      `<b>Society Settlement Bank / Gateway Details:</b><br/>` +
      (holder ? `A/c Holder: <b>${holder}</b><br/>` : "") +
      (bankName ? `Bank: <b>${bankName}</b> | A/c: <b>${acct}</b> | IFSC: <b>${ifsc}</b><br/>` : "") +
      (vpa ? `UPI ID: <b>${vpa}</b><br/>` : "") +
      (link ? `Gateway Link: <a href="${link}" target="_blank">${link}</a><br/>` : "") +
      `<div class="row" style="margin-top:6px;">` +
      `<button type="button" class="btn-wa" id="btnShareBankWa" style="padding:6px;font-size:12px;">Send Bank Info (WhatsApp)</button>` +
      `<button type="button" class="btn-sms" id="btnShareBankSms" style="padding:6px;font-size:12px;">Send Bank Info (SMS)</button>` +
      `</div>`;
    box.classList.remove("hidden");

    const getCurPhone = () => {
      const p = findSelectedPledge();
      if (p && p.donor_phone) return p.donor_phone;
      const did = document.getElementById("selDonor").value;
      if (did) {
        const d = (session.donors || []).find((x) => String(x.id) === did);
        if (d && d.phone) return d.phone;
      }
      return document.getElementById("newDonorPhone").value.trim();
    };
    document.getElementById("btnShareBankWa").onclick = () => dispatchWhatsApp(getCurPhone(), shareTxt);
    document.getElementById("btnShareBankSms").onclick = () => dispatchSms(getCurPhone(), shareTxt);
  }

  function renderSplitLegs() {
    const el = document.getElementById("splitLegsList");
    const total = splitLegs.reduce((acc, lg) => acc + Number(lg.amount), 0);
    if (!splitLegs.length) {
      el.innerHTML = `<div style="font-size:12px;color:#475569;">Add 2 or more payment modes (e.g., Cash + UPI QR + Bank/Cheque).</div>`;
    } else {
      el.innerHTML = splitLegs.map((lg, idx) => `
        <div class="split-leg-item">
          <div><b>${lg.payment_mode}</b>${lg.gateway_code ? " [" + lg.gateway_code + "]" : ""} · INR ${Number(lg.amount).toFixed(2)} ${lg.reference_no ? `<span style="color:#64748B;">(${lg.reference_no})</span>` : ""}</div>
          <button type="button" class="btn-mini" data-rm-leg="${idx}">✕</button>
        </div>
      `).join("");
      el.querySelectorAll("[data-rm-leg]").forEach((btn) => {
        btn.addEventListener("click", () => {
          splitLegs.splice(Number(btn.getAttribute("data-rm-leg")), 1);
          renderSplitLegs();
        });
      });
    }
    if (document.getElementById("chkSplitMode").checked) {
      document.getElementById("inpAmount").value = total > 0 ? total.toFixed(2) : "";
      updateDifferencePill();
    }
  }

  function applyPledgeToCollectForm(pledgeKey) {
    const selPledge = document.getElementById("selPledge");
    selPledge.value = pledgeKey;
    const p = findSelectedPledge();
    if (!p) return;
    if (p.donor_id) {
      document.getElementById("selDonor").value = String(p.donor_id);
      toggleCollectWalkin();
    } else {
      document.getElementById("selDonor").value = "";
      toggleCollectWalkin();
      document.getElementById("newDonorName").value = p.donor_name || "";
      document.getElementById("newDonorPhone").value = p.donor_phone || "";
    }
    document.getElementById("selCampaign").value = String(p.campaign_id);
    document.getElementById("inpPromised").value = p.pledged_amount.toFixed(2);
    document.getElementById("inpPromised").readOnly = true;
    if (!document.getElementById("chkSplitMode").checked) {
      document.getElementById("inpAmount").value = p.balance_amount > 0 ? p.balance_amount.toFixed(2) : p.pledged_amount.toFixed(2);
    }
    document.getElementById("receiptSendCard").classList.add("hidden");
    updateDifferencePill();
    renderBankInfoBox();
    switchTab("tabCollect");
  }

  function togglePromiseWalkin() {
    document.getElementById("prWalkinFields").classList.toggle("hidden", !!document.getElementById("prDonor").value);
  }

  function toggleCollectWalkin() {
    document.getElementById("walkinFields").classList.toggle("hidden", !!document.getElementById("selDonor").value);
  }

  async function renderApp() {
    document.getElementById("loginView").classList.add("hidden");
    document.getElementById("appView").classList.remove("hidden");
    document.getElementById("navTabs").classList.remove("hidden");
    setServerBase(getServerBase());

    const c = session.collector;
    document.getElementById("collectorBanner").textContent = `${c.full_name} (${c.collector_code}) · ${c.assigned_zone}`;

    // Campaigns
    const campHtml = (session.campaigns || []).map((x) => `<option value="${x.id}">${x.code} — ${x.name}</option>`).join("");
    document.getElementById("prCampaign").innerHTML = campHtml;
    document.getElementById("selCampaign").innerHTML = campHtml;

    // Donors
    const donorOpts = `<option value="">-- Register New Donor --</option>` +
      (session.donors || []).map((d) => `<option value="${d.id}">${d.full_name} (${d.phone})</option>`).join("");
    document.getElementById("prDonor").innerHTML = donorOpts;
    document.getElementById("selDonor").innerHTML = donorOpts;

    // Default promise due date (+30 days)
    const d30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    if (!document.getElementById("prDueDate").value) document.getElementById("prDueDate").value = d30;

    // Gateways
    const gws = session.payment_gateways || [];
    const gwHtml = `<option value="">-- Default Settlement Bank --</option>` +
      gws.map((g) => `<option value="${g.code}">${g.name}${g.bank_name ? " (" + g.bank_name + ")" : ""}</option>`).join("");
    document.getElementById("selGateway").innerHTML = gwHtml;
    document.getElementById("spGateway").innerHTML = gwHtml;

    // Configured Banks & Gateways summary in Settings Tab
    const banksSum = document.getElementById("configuredBanksSummary");
    const banks = session.bank_accounts || [];
    banksSum.innerHTML =
      `<b>Active Bank Accounts (${banks.length}) &amp; Payment Gateways (${gws.length}):</b><br/>` +
      (banks.map((b) => `• ${b.bank_name} A/c ${b.account_number} (IFSC: ${b.ifsc_code || "-"}, UPI: ${b.upi_id || "-"})`).join("<br/>") || "Configure in Desktop -> Accounting -> Bank Accounts & Payment Gateways") +
      (gws.length ? `<br/><br/><b>Enabled Gateways:</b> ` + gws.map((g) => `${g.code} [${g.gateway_type}]`).join(", ") : "");

    await refreshPledgesAndQueue();
    togglePromiseWalkin();
    toggleCollectWalkin();
    renderSplitLegs();
    renderBankInfoBox();
    updateDifferencePill();
  }

  async function refreshPledgesAndQueue() {
    cachedCombinedPledges = await getCombinedPledges();
    const selPledge = document.getElementById("selPledge");
    const prevKey = selPledge.value;
    selPledge.innerHTML =
      `<option value="">-- Direct Collection (No Prior Promise) --</option>` +
      cachedCombinedPledges.map((p) =>
        `<option value="${p.key}">${p.pledge_no} · ${p.donor_name} · Prom ₹${p.pledged_amount.toFixed(0)} / Bal ₹${p.balance_amount.toFixed(0)}</option>`
      ).join("");
    if (prevKey) selPledge.value = prevKey;

    const pList = document.getElementById("pledgesList");
    if (!cachedCombinedPledges.length) {
      pList.innerHTML = `<div class="sub">No open promises yet. Tap '+ Register New Donor Promise' above.</div>`;
    } else {
      pList.innerHTML = cachedCombinedPledges.map((p) => {
        const camp = (session.campaigns || []).find((x) => x.id === p.campaign_id);
        return `
          <div class="list-item">
            <div class="top">
              <span>${p.pledge_no} · ${p.donor_name}</span>
              <span style="color:${p.balance_amount > 0 ? "#B45309" : "#15803D"};">Bal: ₹${p.balance_amount.toFixed(2)}</span>
            </div>
            <div class="sub">${camp ? camp.name : ""} · Promised: ₹${p.pledged_amount.toFixed(2)} · Collected: ₹${p.collected_amount.toFixed(2)} · ${p.status}</div>
            <button class="btn-ok" data-collect-key="${p.key}" style="margin-top:8px;padding:7px;font-size:12.5px;">Collect Payment &rarr;</button>
          </div>
        `;
      }).join("");
      pList.querySelectorAll("[data-collect-key]").forEach((btn) => {
        btn.addEventListener("click", () => applyPledgeToCollectForm(btn.getAttribute("data-collect-key")));
      });
    }

    const offPledges = await idbGetAll("offline_pledges");
    const pendingPledges = offPledges.filter((p) => !p.synced);
    const allRcpts = await idbGetAll("receipts");
    const pendingRcpts = allRcpts.filter((r) => !r.synced);

    let cash = 0, upi = 0;
    allRcpts.forEach((r) => {
      if (Array.isArray(r.split_payments) && r.split_payments.length > 0) {
        r.split_payments.forEach((lg) => {
          if (lg.payment_mode === "CASH") cash += Number(lg.amount);
          else upi += Number(lg.amount);
        });
      } else if (r.payment_mode === "CASH") {
        cash += Number(r.amount);
      } else {
        upi += Number(r.amount);
      }
    });

    document.getElementById("kpiPromises").textContent = String(pendingPledges.length);
    document.getElementById("kpiQueued").textContent = String(pendingRcpts.length);
    document.getElementById("kpiCash").textContent = "₹" + cash.toFixed(0);
    document.getElementById("kpiUpi").textContent = "₹" + upi.toFixed(0);

    const qEl = document.getElementById("queueList");
    if (!allRcpts.length && !offPledges.length) {
      qEl.innerHTML = `<div style="font-size:13px;color:#64748B;">No offline promises or receipts queued yet.</div>`;
      return;
    }

    qEl.innerHTML = allRcpts.slice().reverse().map((r, idx) => {
      const prom = Number(r.promised_amount || r.amount);
      const coll = Number(r.amount);
      const diff = Number(r.balance_difference != null ? r.balance_difference : Math.max(0, prom - coll));
      const splitTxt = Array.isArray(r.split_payments) && r.split_payments.length > 1
        ? r.split_payments.map((lg) => `${lg.payment_mode}: ₹${Number(lg.amount).toFixed(2)}`).join(" + ")
        : "";
      const msgText = buildReceiptMsg(r);
      return `
        <div class="list-item">
          <div class="top">
            <span>${r.official_receipt_no || r.offline_temp_receipt_no}</span>
            <span style="color:${r.synced ? "#15803D" : "#B45309"};">${r.synced ? "SYNCED" : "PENDING SYNC"}</span>
          </div>
          <div class="sub">
            <b>${r.donor_display_name}</b> (${r.donor_phone_display || "-"})<br/>
            Promised: ₹${prom.toFixed(2)} · Collected: ₹${coll.toFixed(2)} ·
            <b style="color:${diff > 0 ? "#B45309" : "#15803D"};">Diff: ₹${diff.toFixed(2)}</b><br/>
            Mode: ${splitTxt || r.payment_mode}
          </div>
          <div class="row" style="margin-top:6px;">
            <button type="button" class="btn-wa" data-q-wa="${idx}" style="padding:6px;font-size:12px;">WhatsApp</button>
            <button type="button" class="btn-sms" data-q-sms="${idx}" style="padding:6px;font-size:12px;">SMS (Offline)</button>
          </div>
        </div>
      `;
    }).join("");

    const revList = allRcpts.slice().reverse();
    qEl.querySelectorAll("[data-q-wa]").forEach((b) => {
      b.onclick = () => {
        const r = revList[Number(b.getAttribute("data-q-wa"))];
        dispatchWhatsApp(r.donor_phone_display, buildReceiptMsg(r));
      };
    });
    qEl.querySelectorAll("[data-q-sms]").forEach((b) => {
      b.onclick = () => {
        const r = revList[Number(b.getAttribute("data-q-sms"))];
        dispatchSms(r.donor_phone_display, buildReceiptMsg(r));
      };
    });
  }

  function buildReceiptMsg(r) {
    const prom = Number(r.promised_amount || r.amount);
    const coll = Number(r.amount);
    const diff = Number(r.balance_difference != null ? r.balance_difference : Math.max(0, prom - coll));
    const splitTxt = Array.isArray(r.split_payments) && r.split_payments.length > 1
      ? r.split_payments.map((lg) => `${lg.payment_mode}: INR ${Number(lg.amount).toFixed(2)}${lg.reference_no ? " (" + lg.reference_no + ")" : ""}`).join(" + ")
      : "";
    return [
      `Dear ${r.donor_display_name},`,
      `Thank you for your donation to ${(session.society && session.society.name) || "our Society"}.`,
      `Receipt No: ${r.official_receipt_no || r.offline_temp_receipt_no}`,
      `Amount Promised: INR ${prom.toFixed(2)}`,
      `Amount Collected: INR ${coll.toFixed(2)} (${r.payment_mode})`,
      splitTxt ? `Split Modes: ${splitTxt}` : "",
      `Difference / Balance Due: INR ${diff.toFixed(2)}`,
      (session.society && session.society.has_80g && session.society.reg_80g) ? `80G Reg: ${session.society.reg_80g}` : "",
    ].filter(Boolean).join("\n");
  }

  function switchTab(tabId) {
    ["tabPromise", "tabCollect", "tabPledges", "tabSync"].forEach((id) => {
      document.getElementById(id).classList.toggle("hidden", id !== tabId);
    });
    document.querySelectorAll("#navTabs button").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-tab") === tabId);
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function savePromiseOffline(goToCollect) {
    const donorVal = document.getElementById("prDonor").value;
    const campId = Number(document.getElementById("prCampaign").value);
    const amount = Number(document.getElementById("prAmount").value);
    const dueDate = document.getElementById("prDueDate").value || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const remarks = document.getElementById("prRemarks").value.trim() || null;

    if (!amount || amount <= 0) {
      showStatus("promiseStatus", "Enter a valid Promised / Offered Amount greater than zero.", true);
      return;
    }

    let donor_id = null, donor_name = null, donor_phone = null, donor_zone = null;
    let displayName = "", displayPhone = "";
    if (donorVal) {
      donor_id = Number(donorVal);
      const dObj = (session.donors || []).find((d) => String(d.id) === donorVal);
      displayName = dObj ? dObj.full_name : "Donor";
      displayPhone = dObj ? dObj.phone : "";
    } else {
      donor_name = document.getElementById("prNewName").value.trim();
      donor_phone = document.getElementById("prNewPhone").value.trim();
      donor_zone = document.getElementById("prNewZone").value.trim() || null;
      if (!donor_name || !donor_phone) {
        showStatus("promiseStatus", "Select an existing donor OR enter Donor Full Name and Mobile Number.", true);
        return;
      }
      displayName = donor_name;
      displayPhone = donor_phone;
    }

    session.local_pledge_seq = (session.local_pledge_seq || 0) + 1;
    const tempPledgeNo = `PLG-${session.collector.collector_code}-OFF-${String(session.local_pledge_seq).padStart(4, "0")}`;
    const puuid = genUUID();

    const pledgeRec = {
      offline_pledge_uuid: puuid,
      offline_temp_pledge_no: tempPledgeNo,
      official_pledge_no: null,
      server_pledge_id: null,
      donor_id,
      donor_name,
      donor_phone,
      donor_zone,
      donor_display_name: displayName,
      donor_phone_display: displayPhone,
      campaign_id: campId,
      pledged_amount: amount.toFixed(2),
      collected_amount: "0.00",
      due_date: dueDate,
      remarks,
      synced: false,
    };

    await idbPut("offline_pledges", pledgeRec);
    await idbPut("meta", { key: "session", data: session });
    await refreshPledgesAndQueue();

    document.getElementById("prNewName").value = "";
    document.getElementById("prNewPhone").value = "";
    document.getElementById("prNewZone").value = "";
    document.getElementById("prAmount").value = "";
    document.getElementById("prRemarks").value = "";

    const campObj = (session.campaigns || []).find((x) => x.id === campId);
    const prMsg = [
      `Dear ${displayName},`,
      `Thank you for your generous donation promise to ${(session.society && session.society.name) || "our Society"}.`,
      `Promise Ref: ${tempPledgeNo}`,
      `Campaign: ${campObj ? campObj.name : "Society Fund"}`,
      `Amount Promised: INR ${amount.toFixed(2)} (Due: ${dueDate})`,
    ].join("\n");

    lastSavedPromiseMsg = { phone: displayPhone, text: prMsg, pledgeKey: "OFF:" + puuid };

    if (goToCollect) {
      document.getElementById("promiseSendCard").classList.add("hidden");
      applyPledgeToCollectForm("OFF:" + puuid);
      showStatus("collectStatus", `Step 1 complete (${tempPledgeNo})! Now enter Collected Amount & Payment Mode below.`, false);
    } else {
      showStatus("promiseStatus", `Promise ${tempPledgeNo} saved offline for ${displayName} (INR ${amount.toFixed(2)}).`, false);
      document.getElementById("promiseSendPreview").textContent = prMsg;
      document.getElementById("promiseSendCard").classList.remove("hidden");
    }
  }

  async function doLogin(collectorCode, pin, targetStatusId) {
    const res = await fetch(apiUrl("/api/donations/pwa/login"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ collector_code: collectorCode, pin }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Sign-in failed");
    const prevSeq = session ? (session.local_seq || 0) : 0;
    const prevPSeq = session ? (session.local_pledge_seq || 0) : 0;
    session = {
      ...data,
      pin,
      local_seq: Math.max(prevSeq, data.collector.last_receipt_seq || 0),
      local_pledge_seq: prevPSeq,
    };
    await idbPut("meta", { key: "session", data: session });
    await renderApp();
    if (targetStatusId) showStatus(targetStatusId, "Master data, Bank Accounts & Payment Gateways refreshed!", false);
  }

  async function init() {
    updateNetBadge();
    setServerBase(getServerBase());
    db = await openDB();
    const saved = await idbGet("meta", "session");
    if (saved && saved.data) {
      session = saved.data;
      await renderApp();
    }

    document.querySelectorAll("#navTabs button").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.getAttribute("data-tab")));
    });

    document.getElementById("prDonor").addEventListener("change", togglePromiseWalkin);
    document.getElementById("selDonor").addEventListener("change", () => { toggleCollectWalkin(); renderBankInfoBox(); });
    document.getElementById("selMode").addEventListener("change", renderBankInfoBox);
    document.getElementById("selGateway").addEventListener("change", renderBankInfoBox);
    document.getElementById("spMode").addEventListener("change", renderBankInfoBox);
    document.getElementById("spGateway").addEventListener("change", renderBankInfoBox);
    document.getElementById("inpPromised").addEventListener("input", updateDifferencePill);
    document.getElementById("inpAmount").addEventListener("input", updateDifferencePill);

    document.getElementById("btnGoNewPromise").addEventListener("click", () => switchTab("tabPromise"));
    document.getElementById("btnPromiseAndCollect").addEventListener("click", () => savePromiseOffline(true));
    document.getElementById("btnPromiseOnly").addEventListener("click", () => savePromiseOffline(false));
    document.getElementById("btnPrSendWa").addEventListener("click", () => dispatchWhatsApp(lastSavedPromiseMsg.phone, lastSavedPromiseMsg.text));
    document.getElementById("btnPrSendSms").addEventListener("click", () => dispatchSms(lastSavedPromiseMsg.phone, lastSavedPromiseMsg.text));
    document.getElementById("btnPrProceedCollect").addEventListener("click", () => {
      if (lastSavedPromiseMsg.pledgeKey) applyPledgeToCollectForm(lastSavedPromiseMsg.pledgeKey);
    });

    document.getElementById("btnRcptSendWa").addEventListener("click", () => dispatchWhatsApp(lastSavedReceiptMsg.phone, lastSavedReceiptMsg.text));
    document.getElementById("btnRcptSendSms").addEventListener("click", () => dispatchSms(lastSavedReceiptMsg.phone, lastSavedReceiptMsg.text));
    document.getElementById("btnRcptNativeShare").addEventListener("click", () => dispatchNativeShare(lastSavedReceiptMsg.text));
    document.getElementById("btnRcptCopy").addEventListener("click", () => copyToClipboard(lastSavedReceiptMsg.text));

    document.getElementById("selPledge").addEventListener("change", () => {
      const p = findSelectedPledge();
      if (p) {
        if (p.donor_id) {
          document.getElementById("selDonor").value = String(p.donor_id);
          toggleCollectWalkin();
        } else {
          document.getElementById("selDonor").value = "";
          toggleCollectWalkin();
          document.getElementById("newDonorName").value = p.donor_name || "";
          document.getElementById("newDonorPhone").value = p.donor_phone || "";
        }
        document.getElementById("selCampaign").value = String(p.campaign_id);
        document.getElementById("inpPromised").value = p.pledged_amount.toFixed(2);
        document.getElementById("inpPromised").readOnly = true;
        if (!document.getElementById("chkSplitMode").checked) {
          document.getElementById("inpAmount").value = p.balance_amount.toFixed(2);
        }
      } else {
        document.getElementById("inpPromised").readOnly = false;
      }
      updateDifferencePill();
      renderBankInfoBox();
    });

    document.getElementById("chkSplitMode").addEventListener("change", (e) => {
      const isSplit = e.target.checked;
      document.getElementById("singleModePanel").classList.toggle("hidden", isSplit);
      document.getElementById("splitModePanel").classList.toggle("hidden", !isSplit);
      document.getElementById("inpAmount").readOnly = isSplit;
      renderSplitLegs();
      renderBankInfoBox();
    });

    document.getElementById("btnAddSplitLeg").addEventListener("click", () => {
      const mode = document.getElementById("spMode").value;
      const amt = Number(document.getElementById("spAmt").value);
      const gwCode = document.getElementById("spGateway").value || null;
      const ref = document.getElementById("spRef").value.trim() || null;
      if (!amt || amt <= 0) {
        showStatus("collectStatus", "Enter a valid positive amount for the split leg.", true);
        return;
      }
      splitLegs.push({ payment_mode: mode, gateway_code: gwCode, amount: amt.toFixed(2), reference_no: ref });
      document.getElementById("spAmt").value = "";
      document.getElementById("spRef").value = "";
      renderSplitLegs();
    });

    document.getElementById("btnLogin").addEventListener("click", async () => {
      setServerBase(document.getElementById("cfgServerUrlLogin").value);
      const code = document.getElementById("loginCode").value.trim().toUpperCase();
      const pin = document.getElementById("loginPin").value.trim();
      try {
        await doLogin(code, pin, null);
      } catch (err) {
        showStatus("loginStatus", "Cannot sign in at " + getServerBase() + ": " + (err.message || err), true);
      }
    });

    document.getElementById("btnTestConn").addEventListener("click", async () => {
      setServerBase(document.getElementById("cfgServerUrlLogin").value);
      try {
        const res = await fetch(apiUrl("/api/health"));
        const data = await res.json();
        if (!res.ok) throw new Error("HTTP " + res.status);
        showStatus("loginStatus", `Connected to ${getServerBase()} | ${data.organization || "SocietyERP"} | PG16 DB: ${data.database_connected ? "OK" : "OFFLINE"}`, !data.database_connected);
      } catch (err) {
        showStatus("loginStatus", `Cannot reach ${getServerBase()} — Ensure Office Wi-Fi is ON & server port 8000 is running.`, true);
      }
    });

    document.getElementById("btnSaveServerUrl").addEventListener("click", () => {
      setServerBase(document.getElementById("cfgServerUrlSettings").value);
      showStatus("settingsStatus", "Saved Office Server URL: " + getServerBase(), false);
    });

    document.getElementById("btnRefreshMaster").addEventListener("click", async () => {
      setServerBase(document.getElementById("cfgServerUrlSettings").value);
      try {
        await doLogin(session.collector.collector_code, session.pin, "settingsStatus");
      } catch (err) {
        showStatus("settingsStatus", "Refresh failed (must be on Office Wi-Fi): " + (err.message || err), true);
      }
    });

    // 100% OFFLINE DYNAMIC UPI QR GENERATION
    document.getElementById("btnGenQr").addEventListener("click", () => {
      let amount = Number(document.getElementById("inpAmount").value);
      let gwCode = document.getElementById("selGateway").value || null;
      if (document.getElementById("chkSplitMode").checked) {
        const upiLegs = splitLegs.filter((x) => x.payment_mode === "UPI_QR");
        if (upiLegs.length) {
          amount = upiLegs.reduce((a, b) => a + Number(b.amount), 0);
          gwCode = upiLegs[0].gateway_code || gwCode;
        }
      }
      if (!amount || amount <= 0) {
        showStatus("collectStatus", "Enter a valid Collected Amount (or add a UPI split leg) to generate UPI QR.", true);
        return;
      }
      const p = findSelectedPledge();
      const donorId = document.getElementById("selDonor").value;
      const dObj = (session.donors || []).find((d) => String(d.id) === donorId);
      const donorName = (p && p.donor_name) || (dObj && dObj.full_name) || document.getElementById("newDonorName").value.trim() || "Donor";
      const tempRef = `${session.collector.receipt_prefix}-QR-${Date.now().toString().slice(-5)}`;
      const { uri, vpa, payee } = buildUpiUri(amount, tempRef, donorName, gwCode);

      document.getElementById("qrBox").classList.remove("hidden");
      document.getElementById("qrTitle").textContent = `Scan to Pay INR ${amount.toFixed(2)} -> ${payee} (${vpa})`;
      document.getElementById("qrUriText").textContent = uri;
      document.getElementById("upiDeepLink").href = uri;

      const qrContainer = document.getElementById("qrContainer");
      try {
        // Pure-JS Offline SVG QR — works 100% even in Airplane Mode!
        qrContainer.innerHTML = window.OfflineQR.toSvg(uri, 215);
      } catch (err) {
        qrContainer.innerHTML = `<div style="padding:10px;background:#FEF3C7;border-radius:8px;font-size:12px;">UPI ID: <b>${vpa}</b> | Amount: INR ${amount.toFixed(2)}</div>`;
      }
    });

    document.getElementById("btnSaveReceipt").addEventListener("click", async () => {
      const isSplit = document.getElementById("chkSplitMode").checked;
      if (isSplit && splitLegs.length < 2) {
        showStatus("collectStatus", "Add at least 2 split payment legs (or uncheck Split Payment for single mode).", true);
        return;
      }
      const amount = Number(document.getElementById("inpAmount").value);
      const rawProm = Number(document.getElementById("inpPromised").value);
      const promised = rawProm > 0 ? rawProm : amount;
      const campaign_id = Number(document.getElementById("selCampaign").value);
      const pledgeObj = findSelectedPledge();
      const donorVal = document.getElementById("selDonor").value;
      const payment_mode = isSplit ? "SPLIT" : document.getElementById("selMode").value;
      const gateway_code = isSplit ? null : (document.getElementById("selGateway").value || null);
      const upi_txn_ref = isSplit ? null : (document.getElementById("inpUtr").value.trim() || null);
      const remarks = document.getElementById("inpRemarks").value.trim() || null;

      if (!amount || amount <= 0) {
        showStatus("collectStatus", "Amount collected must be greater than zero.", true);
        return;
      }

      let donor_id = null, donor_name = null, donor_phone = null, displayName = "", displayPhone = "";
      if (donorVal) {
        donor_id = Number(donorVal);
        const dObj = (session.donors || []).find((d) => String(d.id) === donorVal);
        displayName = dObj ? dObj.full_name : "Donor";
        displayPhone = dObj ? dObj.phone : "";
      } else {
        donor_name = document.getElementById("newDonorName").value.trim();
        donor_phone = document.getElementById("newDonorPhone").value.trim();
        if (!donor_name || !donor_phone) {
          showStatus("collectStatus", "Select a donor OR enter Donor Name & Mobile Number.", true);
          return;
        }
        displayName = donor_name;
        displayPhone = donor_phone;
      }

      const prior = pledgeObj ? pledgeObj.collected_amount : 0;
      const diff = Math.max(0, promised - (prior + amount));

      session.local_seq = (session.local_seq || 0) + 1;
      const tempNo = `${session.collector.receipt_prefix}-OFF-${String(session.local_seq).padStart(5, "0")}`;
      const record = {
        offline_client_uuid: genUUID(),
        offline_temp_receipt_no: tempNo,
        official_receipt_no: null,
        donor_id,
        donor_name,
        donor_phone,
        donor_display_name: displayName,
        donor_phone_display: displayPhone,
        campaign_id,
        pledge_id: (pledgeObj && pledgeObj.pledge_id) || null,
        offline_pledge_uuid: (pledgeObj && pledgeObj.offline_pledge_uuid) || null,
        promised_amount: promised.toFixed(2),
        amount: amount.toFixed(2),
        balance_difference: diff.toFixed(2),
        payment_mode,
        gateway_code,
        split_payments: isSplit ? splitLegs.slice() : null,
        upi_txn_ref,
        remarks,
        collected_at: new Date().toISOString(),
        synced: false,
      };

      await idbPut("receipts", record);

      // Update local offline pledge collected_amount so balance refreshes immediately
      if (pledgeObj && pledgeObj.offline_pledge_uuid) {
        const offP = await idbGet("offline_pledges", pledgeObj.offline_pledge_uuid);
        if (offP) {
          offP.collected_amount = (Number(offP.collected_amount || 0) + amount).toFixed(2);
          await idbPut("offline_pledges", offP);
        }
      } else if (pledgeObj && pledgeObj.pledge_id) {
        const sp = (session.open_pledges || []).find((x) => x.id === pledgeObj.pledge_id);
        if (sp) {
          sp.collected_amount = (Number(sp.collected_amount || 0) + amount).toFixed(2);
          sp.balance_amount = Math.max(0, Number(sp.pledged_amount) - Number(sp.collected_amount)).toFixed(2);
        }
      }

      await idbPut("meta", { key: "session", data: session });
      await refreshPledgesAndQueue();

      const msgText = buildReceiptMsg(record);
      lastSavedReceiptMsg = { phone: displayPhone, text: msgText };

      // Clear form
      splitLegs = [];
      document.getElementById("chkSplitMode").checked = false;
      document.getElementById("singleModePanel").classList.remove("hidden");
      document.getElementById("splitModePanel").classList.add("hidden");
      document.getElementById("inpAmount").readOnly = false;
      document.getElementById("inpPromised").readOnly = false;
      document.getElementById("selPledge").value = "";
      document.getElementById("inpPromised").value = "";
      document.getElementById("inpAmount").value = "";
      document.getElementById("inpUtr").value = "";
      document.getElementById("inpRemarks").value = "";
      document.getElementById("qrBox").classList.add("hidden");
      renderSplitLegs();
      updateDifferencePill();

      showStatus("collectStatus", `Receipt ${tempNo} saved offline! Send confirmation to donor below.`, false);
      document.getElementById("receiptSendPreview").textContent = msgText;
      document.getElementById("receiptSendCard").classList.remove("hidden");
    });

    document.getElementById("btnSyncNow").addEventListener("click", async () => {
      const offPledges = await idbGetAll("offline_pledges");
      const pendingPledges = offPledges.filter((p) => !p.synced);
      const allRcpts = await idbGetAll("receipts");
      const pendingRcpts = allRcpts.filter((r) => !r.synced);

      if (!pendingPledges.length && !pendingRcpts.length) {
        showStatus("syncStatus", "All promises and receipts are already synced with the office server.", false);
        return;
      }

      try {
        const payload = {
          collector_code: session.collector.collector_code,
          pin: session.pin,
          device_id: (window.AndroidBridge ? "APK-" : "PWA-") + (navigator.platform || "MOBILE").slice(0, 18),
          pledges: pendingPledges.map((p) => ({
            offline_pledge_uuid: p.offline_pledge_uuid,
            offline_temp_pledge_no: p.offline_temp_pledge_no,
            donor_id: p.donor_id,
            donor_name: p.donor_name,
            donor_phone: p.donor_phone,
            donor_zone: p.donor_zone,
            campaign_id: p.campaign_id,
            pledged_amount: p.pledged_amount,
            due_date: p.due_date,
            remarks: p.remarks,
          })),
          items: pendingRcpts.map((r) => ({
            offline_client_uuid: r.offline_client_uuid,
            offline_temp_receipt_no: r.offline_temp_receipt_no,
            donor_id: r.donor_id,
            donor_name: r.donor_name,
            donor_phone: r.donor_phone,
            campaign_id: r.campaign_id,
            pledge_id: r.pledge_id,
            offline_pledge_uuid: r.offline_pledge_uuid,
            promised_amount: r.promised_amount,
            amount: r.amount,
            payment_mode: r.payment_mode,
            gateway_code: r.gateway_code,
            split_payments: r.split_payments || null,
            upi_txn_ref: r.upi_txn_ref,
            remarks: r.remarks,
            collected_at: r.collected_at,
          })),
        };

        const res = await fetch(apiUrl("/api/donations/pwa/sync"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const result = await res.json();
        if (!res.ok) throw new Error(result.detail || "Sync failed");

        for (const pm of (result.pledge_mappings || [])) {
          const item = offPledges.find((x) => x.offline_pledge_uuid === pm.offline_pledge_uuid);
          if (item) {
            item.synced = true;
            item.official_pledge_no = pm.official_pledge_no;
            item.server_pledge_id = pm.pledge_id;
            await idbPut("offline_pledges", item);
          }
        }
        for (const m of (result.mappings || [])) {
          const item = allRcpts.find((x) => x.offline_client_uuid === m.offline_client_uuid);
          if (item) {
            item.synced = true;
            item.official_receipt_no = m.official_receipt_no;
            if (m.promised_amount) item.promised_amount = m.promised_amount;
            if (m.balance_difference != null) item.balance_difference = m.balance_difference;
            await idbPut("receipts", item);
          }
        }
        await refreshPledgesAndQueue();
        showStatus(
          "syncStatus",
          `Sync ${result.batch_code} complete! Promises: ${result.pledges_accepted || 0} | Receipts: ${result.accepted_count} (Dups: ${result.duplicate_count}) | Cash: ₹${result.cash_total} | UPI: ₹${result.upi_total} | Other: ₹${result.other_total || "0.00"}.`,
          false
        );
      } catch (err) {
        showStatus("syncStatus", `Sync failed (${getServerBase()}): ${err.message || err}. Connect to Office Wi-Fi and tap Sync again.`, true);
      }
    });

    document.getElementById("btnLogout").addEventListener("click", async () => {
      session = null;
      await idbPut("meta", { key: "session", data: null });
      window.location.reload();
    });
  }

  init();
})();
