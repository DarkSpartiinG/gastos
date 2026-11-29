import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, setDoc, updateDoc, deleteDoc, onSnapshot, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig as configArchivo } from "./config.js";

const ORIGENES_POR_DEFECTO = ["Yape", "Plin", "BCP", "Interbank", "BBVA", "Scotiabank", "Efectivo", "Otro"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const MESES_CORTOS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const DIAS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

const $ = (sel) => document.querySelector(sel);

// ---------- Utilidades ----------
const fmtNumero = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const soles = (centimos) => "S/ " + fmtNumero.format(centimos / 100);
const aCentimos = (monto) => Math.round(Number(monto) * 100);

const pad = (n) => String(n).padStart(2, "0");
const aISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const deISO = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const hoyISO = () => aISO(new Date());
const fechaDMY = (iso) => { const [y, m, d] = iso.split("-"); return `${d}/${m}/${y}`; };

function escapar(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Acepta "12.5", "12,50", "1,234.50", "1234", "S/ 20"
function leerMonto(texto) {
  let t = String(texto).replace(/s\/|\s/gi, "");
  if (!t) return null;
  if (t.includes(",") && t.includes(".")) t = t.replace(/,/g, "");
  else if (/^\d+,\d{1,2}$/.test(t)) t = t.replace(",", ".");
  else t = t.replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  if (!(n > 0) || n >= 10_000_000) return null;
  return Math.round(n * 100) / 100;
}

function toast(msg, ms = 2600) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.hidden = true), ms);
}

// ---------- Hojas / diálogos (con botón "atrás" de Android) ----------
const pila = [];
let backsPendientes = 0, timerBack = null;

function abrir(dlg, { reemplazar = false } = {}) {
  if (dlg.open) return;
  dlg.showModal();
  pila.push(dlg);
  const estado = { hoja: pila.length };
  reemplazar ? history.replaceState(estado, "") : history.pushState(estado, "");
}
// Cierra sin tocar el historial (para cambiar de una hoja a otra con replaceState)
function cerrarSinHistorial(dlg) {
  const i = pila.indexOf(dlg);
  if (i >= 0) pila.splice(i, 1);
  dlg.close();
}
function alCerrarDialogo(dlg) {
  const i = pila.indexOf(dlg);
  if (i < 0) return; // ya se quitó (por "atrás" o por cambio de hoja)
  pila.splice(i, 1);
  backsPendientes++;
  if (!timerBack) timerBack = setTimeout(() => {
    const n = backsPendientes; backsPendientes = 0; timerBack = null;
    history.go(-n);
  }, 0);
}
window.addEventListener("popstate", () => {
  const nivel = history.state?.hoja || 0;
  while (pila.length > nivel) pila.pop().close();
});
document.querySelectorAll("dialog").forEach((dlg) => {
  dlg.addEventListener("close", () => alCerrarDialogo(dlg));
  // Tocar fuera de la hoja la cierra
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close("no"); });
  dlg.querySelectorAll("[data-cerrar]").forEach((b) => b.addEventListener("click", () => dlg.close()));
});

function confirmar(titulo, texto) {
  const dlg = $("#dlg-confirmar");
  $("#conf-titulo").textContent = titulo;
  $("#conf-texto").textContent = texto;
  dlg.returnValue = "";
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => resolve(dlg.returnValue === "si"), { once: true });
    abrir(dlg);
  });
}

// ---------- Vistas ----------
function mostrarVista(id) {
  document.querySelectorAll(".vista").forEach((v) => (v.hidden = v.id !== id));
}

// ---------- Configuración de Firebase ----------
function leerConfigGuardada() {
  try { return JSON.parse(localStorage.getItem("firebaseConfig") || "null"); } catch { return null; }
}
function parsearConfig(texto) {
  const cfg = {};
  const re = /["']?(\w+)["']?\s*:\s*["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(texto))) cfg[m[1]] = m[2];
  return cfg.apiKey && cfg.authDomain && cfg.projectId && cfg.appId ? cfg : null;
}

const config = configArchivo || leerConfigGuardada();
if (!config) {
  mostrarVista("vista-config");
  $("#btn-guardar-config").addEventListener("click", () => {
    const cfg = parsearConfig($("#config-texto").value);
    const err = $("#config-error");
    if (!cfg) {
      err.textContent = "No encontré apiKey, authDomain, projectId y appId. Copia el bloque completo.";
      err.hidden = false;
      return;
    }
    try { localStorage.setItem("firebaseConfig", JSON.stringify(cfg)); } catch {}
    location.reload();
  });
} else {
  iniciar(config);
}

// ---------- App ----------
function iniciar(cfg) {
  const app = initializeApp(cfg);
  const auth = getAuth(app);
  const db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
  });

  const estado = {
    user: null,
    gastos: [],
    origenes: [...ORIGENES_POR_DEFECTO],
    modo: "semana",
    ref: new Date(),
    editandoId: null,
    origenSel: null,
    cargado: false,
  };
  let desuscribir = [];

  // --- Login ---
  getRedirectResult(auth).catch(mostrarErrorLogin);

  $("#btn-login").addEventListener("click", async () => {
    $("#login-error").hidden = true;
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    try {
      await signInWithPopup(auth, provider);
    } catch (e) {
      if (["auth/popup-blocked", "auth/operation-not-supported-in-this-environment", "auth/cancelled-popup-request"].includes(e.code)) {
        try { await signInWithRedirect(auth, provider); } catch (e2) { mostrarErrorLogin(e2); }
      } else if (e.code !== "auth/popup-closed-by-user") {
        mostrarErrorLogin(e);
      }
    }
  });

  function mostrarErrorLogin(e) {
    if (!e) return;
    const el = $("#login-error");
    const mensajes = {
      "auth/unauthorized-domain": `Este dominio (${location.hostname}) no está autorizado. Agrégalo en Firebase → Authentication → Configuración → Dominios autorizados.`,
      "auth/network-request-failed": "Sin conexión. Para entrar la primera vez necesitas internet.",
      "auth/operation-not-allowed": "El inicio con Google no está activado en Firebase → Authentication → Método de acceso.",
    };
    el.textContent = mensajes[e.code] || `No se pudo iniciar sesión (${e.code || e.message}).`;
    el.hidden = false;
  }

  $("#btn-logout").addEventListener("click", async () => {
    $("#hoja-menu").close();
    await signOut(auth);
  });

  onAuthStateChanged(auth, (user) => {
    desuscribir.forEach((f) => f());
    desuscribir = [];
    estado.user = user;
    if (!user) {
      estado.gastos = [];
      mostrarVista("vista-login");
      return;
    }
    mostrarVista("vista-app");
    $("#menu-usuario").textContent = user.email || user.displayName || "";
    suscribir(user.uid);
    render();
  });

  // --- Firestore ---
  const colGastos = () => collection(db, "users", estado.user.uid, "gastos");
  const docAjustes = () => doc(db, "users", estado.user.uid, "config", "ajustes");

  function suscribir(uid) {
    desuscribir.push(onSnapshot(collection(db, "users", uid, "gastos"), (snap) => {
      estado.gastos = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((g) => typeof g.fecha === "string" && typeof g.monto === "number");
      estado.gastos.sort((a, b) => (b.fecha.localeCompare(a.fecha)) || ((b.creadoMs || 0) - (a.creadoMs || 0)));
      estado.cargado = true;
      render();
    }, errorFirestore));

    desuscribir.push(onSnapshot(doc(db, "users", uid, "config", "ajustes"), (snap) => {
      const lista = snap.exists() ? snap.data().origenes : null;
      estado.origenes = Array.isArray(lista) && lista.length ? lista : [...ORIGENES_POR_DEFECTO];
      if ($("#hoja-origenes").open) renderEditOrigenes();
    }, errorFirestore));
  }

  function errorFirestore(e) {
    console.error(e);
    toast(e.code === "permission-denied"
      ? "Permiso denegado: revisa las reglas de Firestore."
      : "Error al sincronizar: " + (e.code || e.message), 5000);
  }

  // Las escrituras se aplican al instante en local (aunque no haya internet)
  // y se sincronizan solas; por eso no esperamos la promesa.
  const escribir = (promesa) => promesa.catch(errorFirestore);

  // --- Periodo ---
  function rango() {
    const r = estado.ref;
    if (estado.modo === "semana") {
      const ini = new Date(r.getFullYear(), r.getMonth(), r.getDate() - ((r.getDay() + 6) % 7));
      const fin = new Date(ini.getFullYear(), ini.getMonth(), ini.getDate() + 6);
      return { ini, fin };
    }
    if (estado.modo === "mes") {
      return { ini: new Date(r.getFullYear(), r.getMonth(), 1), fin: new Date(r.getFullYear(), r.getMonth() + 1, 0) };
    }
    return { ini: new Date(r.getFullYear(), 0, 1), fin: new Date(r.getFullYear(), 11, 31) };
  }

  function etiquetaPeriodo({ ini, fin }) {
    const hoy = new Date();
    if (estado.modo === "semana") {
      const mismoMes = ini.getMonth() === fin.getMonth();
      const label = mismoMes
        ? `${ini.getDate()} – ${fin.getDate()} ${MESES_CORTOS[fin.getMonth()]} ${fin.getFullYear()}`
        : `${ini.getDate()} ${MESES_CORTOS[ini.getMonth()]}${ini.getFullYear() !== fin.getFullYear() ? " " + ini.getFullYear() : ""} – ${fin.getDate()} ${MESES_CORTOS[fin.getMonth()]} ${fin.getFullYear()}`;
      const hoyIso = aISO(hoy);
      const iniIso = aISO(ini);
      const semPasada = aISO(new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - 7));
      const sub = hoyIso >= iniIso && hoyIso <= aISO(fin) ? "Esta semana"
        : semPasada >= iniIso && semPasada <= aISO(fin) ? "Semana pasada" : "Lunes a domingo";
      return { label, sub };
    }
    if (estado.modo === "mes") {
      const actual = ini.getFullYear() === hoy.getFullYear() && ini.getMonth() === hoy.getMonth();
      const mes = MESES[ini.getMonth()];
      return { label: `${mes[0].toUpperCase()}${mes.slice(1)} ${ini.getFullYear()}`, sub: actual ? "Este mes" : "" };
    }
    return { label: String(ini.getFullYear()), sub: ini.getFullYear() === hoy.getFullYear() ? "Este año" : "" };
  }

  function mover(delta) {
    const r = estado.ref;
    if (estado.modo === "semana") estado.ref = new Date(r.getFullYear(), r.getMonth(), r.getDate() + 7 * delta);
    else if (estado.modo === "mes") estado.ref = new Date(r.getFullYear(), r.getMonth() + delta, 1);
    else estado.ref = new Date(r.getFullYear() + delta, 0, 1);
    render();
  }

  $("#btn-prev").addEventListener("click", () => mover(-1));
  $("#btn-next").addEventListener("click", () => mover(1));
  $("#btn-hoy").addEventListener("click", () => { estado.ref = new Date(); render(); });
  document.querySelectorAll(".seg").forEach((b) => b.addEventListener("click", () => {
    estado.modo = b.dataset.modo;
    document.querySelectorAll(".seg").forEach((x) => x.classList.toggle("activo", x === b));
    render();
  }));

  // Deslizar a izquierda/derecha sobre el resumen cambia de periodo
  (() => {
    const zona = $(".cabecera");
    let x0 = null, y0 = null;
    zona.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    zona.addEventListener("touchend", (e) => {
      if (x0 === null) return;
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) mover(dx < 0 ? 1 : -1);
      x0 = null;
    });
  })();

  // --- Render ---
  function render() {
    if (!estado.user) return;
    const r = rango();
    const { label, sub } = etiquetaPeriodo(r);
    $("#periodo-label").textContent = label;
    $("#periodo-sub").textContent = sub;

    const iniIso = aISO(r.ini), finIso = aISO(r.fin);
    const enPeriodo = estado.gastos.filter((g) => g.fecha >= iniIso && g.fecha <= finIso);
    const total = enPeriodo.reduce((s, g) => s + aCentimos(g.monto), 0);
    $("#total-monto").textContent = soles(total);
    $("#total-cantidad").textContent = enPeriodo.length === 1 ? "1 gasto" : `${enPeriodo.length} gastos`;

    // Por origen
    const porOrigen = new Map();
    enPeriodo.forEach((g) => porOrigen.set(g.origen, (porOrigen.get(g.origen) || 0) + aCentimos(g.monto)));
    const filas = [...porOrigen].sort((a, b) => b[1] - a[1]);
    const max = filas.length ? filas[0][1] : 1;
    $("#lista-origenes").innerHTML = filas.length
      ? filas.map(([o, c]) => `
          <li>
            <span class="nombre">${escapar(o)} <span class="sub">${Math.round((c / total) * 100)}%</span></span>
            <span class="valor">${soles(c)}</span>
            <span class="barra-fondo"><span class="barra-relleno" style="width:${Math.max(2, (c / max) * 100)}%"></span></span>
          </li>`).join("")
      : `<li><span class="vacio">Sin gastos en este periodo.</span></li>`;

    // Lista agrupada por fecha
    const cont = $("#lista-gastos");
    if (!enPeriodo.length) {
      cont.innerHTML = `<div class="tarjeta vacio-lista">${estado.cargado ? "No hay gastos en este periodo.<br>Toca <b>Agregar gasto</b> para registrar uno." : "Cargando…"}</div>`;
      return;
    }
    const grupos = new Map();
    enPeriodo.forEach((g) => { if (!grupos.has(g.fecha)) grupos.set(g.fecha, []); grupos.get(g.fecha).push(g); });
    let html = "";
    for (const [fecha, lista] of grupos) {
      const d = deISO(fecha);
      const totalDia = lista.reduce((s, g) => s + aCentimos(g.monto), 0);
      const etiqueta = fecha === hoyISO() ? "Hoy" : DIAS[d.getDay()];
      html += `<div class="grupo-fecha"><span>${etiqueta} ${fechaDMY(fecha)}</span><span>${soles(totalDia)}</span></div>`;
      html += `<div class="lista">` + lista.map((g) => `
        <button class="item" data-id="${escapar(g.id)}">
          <span class="avatar">${escapar(iniciales(g.origen))}</span>
          <span class="info">
            <span class="desc">${escapar(g.descripcion || g.origen)}</span>
            ${g.descripcion ? `<span class="sub">${escapar(g.origen)}</span>` : ""}
          </span>
          <span class="monto">${soles(aCentimos(g.monto))}</span>
        </button>`).join("") + `</div>`;
    }
    cont.innerHTML = html;
  }

  function iniciales(o) {
    const s = String(o || "?").trim();
    return s.length <= 4 ? s.toUpperCase() : s.slice(0, 2).toUpperCase();
  }

  $("#lista-gastos").addEventListener("click", (e) => {
    const b = e.target.closest(".item");
    if (b) abrirFormulario(estado.gastos.find((g) => g.id === b.dataset.id));
  });

  // --- Formulario de gasto ---
  function renderChips(seleccion) {
    const lista = [...estado.origenes];
    if (seleccion && !lista.includes(seleccion)) lista.push(seleccion);
    estado.origenSel = seleccion && lista.includes(seleccion) ? seleccion : null;
    $("#in-origenes").innerHTML = lista.map((o) =>
      `<button type="button" class="chip" role="radio" aria-checked="${o === estado.origenSel}" data-origen="${escapar(o)}">${escapar(o)}</button>`
    ).join("");
  }
  $("#in-origenes").addEventListener("click", (e) => {
    const c = e.target.closest(".chip");
    if (!c) return;
    estado.origenSel = c.dataset.origen;
    document.querySelectorAll("#in-origenes .chip").forEach((x) => x.setAttribute("aria-checked", x === c));
  });

  function abrirFormulario(gasto) {
    estado.editandoId = gasto?.id || null;
    $("#hoja-titulo").textContent = gasto ? "Editar gasto" : "Nuevo gasto";
    $("#in-monto").value = gasto ? fmtNumero.format(gasto.monto).replace(/,/g, "") : "";
    $("#in-fecha").value = gasto?.fecha || hoyISO();
    mostrarAyudaFecha();
    $("#in-desc").value = gasto?.descripcion || "";
    let ultimo = null;
    try { ultimo = localStorage.getItem("ultimoOrigen"); } catch {}
    renderChips(gasto ? gasto.origen : (estado.origenes.includes(ultimo) ? ultimo : null));
    $("#btn-eliminar").hidden = !gasto;
    $("#form-error").hidden = true;
    abrir($("#hoja-gasto"));
    if (!gasto) setTimeout(() => $("#in-monto").focus(), 250);
  }

  // Muestra siempre la fecha como día/mes/año, sin importar el idioma del celular
  const DIAS_LARGOS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  function mostrarAyudaFecha() {
    const v = $("#in-fecha").value;
    $("#fecha-ayuda").textContent = /^\d{4}-\d{2}-\d{2}$/.test(v)
      ? `${v === hoyISO() ? "Hoy, " : ""}${DIAS_LARGOS[deISO(v).getDay()]} ${fechaDMY(v)}` : "";
  }
  $("#in-fecha").addEventListener("input", mostrarAyudaFecha);
  $("#in-fecha").addEventListener("change", mostrarAyudaFecha);

  $("#btn-agregar").addEventListener("click", () => abrirFormulario(null));

  $("#form-gasto").addEventListener("submit", (e) => {
    e.preventDefault();
    const err = $("#form-error");
    const monto = leerMonto($("#in-monto").value);
    const fecha = $("#in-fecha").value;
    const origen = estado.origenSel;
    const descripcion = $("#in-desc").value.trim();
    const fallo = monto === null ? "Escribe un monto válido (ej. 25.50)."
      : !/^\d{4}-\d{2}-\d{2}$/.test(fecha) ? "Elige una fecha."
      : !origen ? "Elige el origen del gasto." : null;
    if (fallo) { err.textContent = fallo; err.hidden = false; return; }

    const datos = { monto, fecha, origen, descripcion, actualizado: serverTimestamp() };
    if (estado.editandoId) {
      escribir(updateDoc(doc(colGastos(), estado.editandoId), datos));
      toast("Gasto actualizado");
    } else {
      escribir(setDoc(doc(colGastos()), { ...datos, creado: serverTimestamp(), creadoMs: Date.now() }));
      toast(navigator.onLine ? "Gasto guardado" : "Guardado sin conexión: se sincronizará solo");
      // Muestra el periodo donde quedó el gasto
      const r = rango();
      if (fecha < aISO(r.ini) || fecha > aISO(r.fin)) estado.ref = deISO(fecha);
    }
    try { localStorage.setItem("ultimoOrigen", origen); } catch {}
    $("#hoja-gasto").close();
    render();
  });

  $("#btn-eliminar").addEventListener("click", async () => {
    const g = estado.gastos.find((x) => x.id === estado.editandoId);
    if (!g) return;
    const ok = await confirmar("¿Eliminar este gasto?",
      `${soles(aCentimos(g.monto))} · ${g.origen} · ${fechaDMY(g.fecha)}${g.descripcion ? " · " + g.descripcion : ""}`);
    if (!ok) return;
    escribir(deleteDoc(doc(colGastos(), g.id)));
    $("#hoja-gasto").close();
    toast("Gasto eliminado");
  });

  // --- Menú ---
  $("#btn-menu").addEventListener("click", () => abrir($("#hoja-menu")));

  $("#btn-editar-origenes").addEventListener("click", () => {
    cerrarSinHistorial($("#hoja-menu"));
    renderEditOrigenes();
    abrir($("#hoja-origenes"), { reemplazar: true });
  });

  // --- Editar orígenes ---
  function guardarOrigenes(lista) {
    estado.origenes = lista;
    renderEditOrigenes();
    escribir(setDoc(docAjustes(), { origenes: lista }, { merge: true }));
  }

  function renderEditOrigenes() {
    const lista = estado.origenes;
    $("#lista-edit-origenes").innerHTML = lista.map((o, i) => `
      <li>
        <span class="nombre">${escapar(o)}</span>
        <button class="btn-icono" data-subir="${i}" aria-label="Subir ${escapar(o)}" ${i === 0 ? "disabled" : ""}>
          <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.4 15.4 12 10.8l4.6 4.6L18 14l-6-6-6 6z"/></svg>
        </button>
        <button class="btn-icono quitar" data-quitar="${i}" aria-label="Quitar ${escapar(o)}" ${lista.length <= 1 ? "disabled" : ""}>
          <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6zM19 4h-3.5l-1-1h-5l-1 1H5v2h14z"/></svg>
        </button>
      </li>`).join("");
  }

  $("#lista-edit-origenes").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const lista = [...estado.origenes];
    if (b.dataset.subir) {
      const i = Number(b.dataset.subir);
      [lista[i - 1], lista[i]] = [lista[i], lista[i - 1]];
      guardarOrigenes(lista);
    } else if (b.dataset.quitar) {
      const i = Number(b.dataset.quitar);
      const ok = await confirmar(`¿Quitar "${lista[i]}"?`, "Dejará de aparecer al agregar gastos. Los gastos que ya lo usan no se borran.");
      if (!ok) return;
      lista.splice(i, 1);
      guardarOrigenes(lista);
    }
  });

  $("#form-origen").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $("#in-origen-nuevo");
    const nombre = input.value.trim().replace(/\s+/g, " ");
    if (!nombre) return;
    if (estado.origenes.some((o) => o.toLowerCase() === nombre.toLowerCase())) { toast("Ese origen ya existe"); return; }
    input.value = "";
    guardarOrigenes([...estado.origenes, nombre]);
    toast(`"${nombre}" agregado`);
  });

  // --- Exportar CSV ---
  $("#btn-exportar").addEventListener("click", () => {
    $("#hoja-menu").close();
    if (!estado.gastos.length) { toast("No hay gastos para exportar"); return; }
    const celda = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const filas = [["Fecha", "Monto (S/)", "Origen", "Descripción"]];
    [...estado.gastos].sort((a, b) => a.fecha.localeCompare(b.fecha))
      .forEach((g) => filas.push([fechaDMY(g.fecha), g.monto.toFixed(2), g.origen, g.descripcion || ""]));
    const csv = "﻿" + filas.map((f) => f.map(celda).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `gastos-${hoyISO()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast("Respaldo descargado");
  });

  // --- Estado de conexión ---
  const actualizarRed = () => ($("#estado-red").hidden = navigator.onLine);
  window.addEventListener("online", actualizarRed);
  window.addEventListener("offline", actualizarRed);
  actualizarRed();

  // Si la app queda abierta y cambia el día, refresca "Hoy"
  document.addEventListener("visibilitychange", () => { if (!document.hidden) render(); });
}

// ---------- Service worker ----------
if ("serviceWorker" in navigator) {
  // Si había una versión anterior instalada, recarga una vez al llegar la nueva
  const teniaVersion = !!navigator.serviceWorker.controller;
  let recargado = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (teniaVersion && !recargado) { recargado = true; location.reload(); }
  });
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(console.error));
}
