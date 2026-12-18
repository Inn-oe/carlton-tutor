// Shared helpers: access code gate and API calls
const CS = (() => {
  const get = (k, d) => { try { const v = localStorage.getItem("cs_" + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const set = (k, v) => { try { localStorage.setItem("cs_" + k, JSON.stringify(v)); } catch (e) {} };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  async function api(url, body, method) {
    const r = await fetch(url, {
      method: method || (body ? "POST" : "GET"),
      headers: { "content-type": "application/json", "x-code": get("code", "") },
      body: body ? JSON.stringify(body) : undefined
    });
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (r.status === 401) { showGate("Please type your access code again."); throw new Error("Wrong access code."); }
    if (!r.ok) throw new Error(j.error || "Something went wrong. Try again.");
    return j;
  }

  // Render text with ``` code blocks safely (no HTML from the server is trusted)
  function renderText(el, text) {
    el.textContent = "";
    String(text).split(/```/).forEach((part, i) => {
      if (i % 2) {
        const pre = document.createElement("pre"); const code = document.createElement("code");
        code.textContent = part.replace(/^[a-zA-Z.#+]*\n/, ""); pre.appendChild(code); el.appendChild(pre);
      } else if (part.trim()) {
        part.trim().split(/\n{2,}/).forEach(par => {
          const p = document.createElement("p"); p.style.margin = ".4em 0";
          par.split(/(`[^`]+`|\*\*[^*]+\*\*)/).forEach(bit => {
            if (/^`[^`]+`$/.test(bit)) { const c = document.createElement("code"); c.textContent = bit.slice(1, -1); p.appendChild(c); }
            else if (/^\*\*[^*]+\*\*$/.test(bit)) { const b = document.createElement("b"); b.textContent = bit.slice(2, -2); p.appendChild(b); }
            else bit.split("\n").forEach((line, k) => { if (k) p.appendChild(document.createElement("br")); p.appendChild(document.createTextNode(line)); });
          });
          el.appendChild(p);
        });
      }
    });
  }

  function showGate(msg) {
    const g = document.getElementById("gate"); if (!g) return;
    g.classList.add("on"); document.getElementById("gatemsg").textContent = msg || "";
    setTimeout(() => document.getElementById("gatecode").focus(), 50);
  }
  function initGate(onReady) {
    const form = document.getElementById("gateform");
    form.addEventListener("submit", async e => {
      e.preventDefault();
      set("code", document.getElementById("gatecode").value.trim());
      try { await api("/api/login", {}); document.getElementById("gate").classList.remove("on"); onReady && onReady(); }
      catch (err) { document.getElementById("gatemsg").textContent = "That code is not right. Ask Inno for your code."; }
    });
    if (!get("code", "")) showGate(""); else api("/api/login", {}).then(() => onReady && onReady()).catch(() => {});
  }
  return { get, set, esc, api, renderText, initGate };
})();
