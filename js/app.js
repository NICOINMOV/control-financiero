/**
 * app.js — Lógica de interfaz. Habla solo con api.js.
 */
import { api, getConfig, saveConfig, clearConfig, isConfigured, FIXED_URL } from './api.js';
import * as local from './offline.js';

// ---------- Utilidades ----------

const $ = (sel) => document.querySelector(sel);

const clp = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 });
const money = (n) => { const v = Math.round(Number(n) || 0); return v < 0 ? '−' + clp.format(-v) : clp.format(v); };

const hoyISO = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function toast(msg, type = 'ok') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast show ${type}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.className = 'toast'), 3000);
}

function showView(id) {
  document.querySelectorAll('[data-view]').forEach((v) => v.classList.toggle('hidden', v.id !== id));
}

// ---------- Conexión (link mágico) ----------

const URL_RE = /^https:\/\/script\.google\.com\/.+\/exec$/;

/**
 * Lee un link mágico (…#u=URL&k=KEY) o una key suelta.
 * Devuelve { url, key } con lo que encuentre.
 */
function parseCredenciales(texto) {
  const t = String(texto || '').trim();
  if (!t) return {};
  const hash = t.includes('#') ? t.slice(t.indexOf('#') + 1) : '';
  if (hash) {
    const p = new URLSearchParams(hash);
    return { url: (p.get('u') || '').trim(), key: (p.get('k') || '').trim() };
  }
  if (URL_RE.test(t)) return { url: t };
  if (/^[\w-]{16,}$/.test(t)) return { key: t };
  return {};
}

/** Prueba la conexión y, si responde, la guarda */
async function conectar({ url, key }) {
  url = FIXED_URL || url || (getConfig() || {}).url || '';
  if (!URL_RE.test(url)) throw new Error('Falta la URL de la Web App');
  if (!key) throw new Error('Falta la API_KEY');
  await api.ping({ url, key });
  saveConfig(url, key);
}

function linkMagico() {
  const c = getConfig();
  if (!c || !c.key) return '';
  const p = new URLSearchParams({ u: c.url, k: c.key });
  return `${location.origin}${location.pathname}#${p}`;
}

async function copiarTexto(texto) {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = texto;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

// ---------- Vista: Configuración ----------

function initSetup() {
  const form = $('#setup-form');
  const cfg = getConfig();

  if (FIXED_URL) {
    $('#url-field').classList.add('hidden');
    form.url.required = false;
    form.url.value = FIXED_URL;
  } else if (cfg) {
    form.url.value = cfg.url;
  }

  // Botón principal: lee el link del portapapeles y conecta
  $('#btn-pegar').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    let texto = '';
    try {
      texto = await navigator.clipboard.readText();
    } catch {
      $('#manual').open = true;
      toast('No pude leer el portapapeles. Pega el link abajo.', 'error');
      return;
    }
    const cred = parseCredenciales(texto);
    if (!cred.key) {
      toast('Lo copiado no es tu link de conexión', 'error');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Conectando…';
    try {
      await conectar(cred);
      toast('Conectado correctamente');
      startApp();
    } catch (err) {
      toast(`No se pudo conectar: ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Pegar link y conectar';
    }
  });

  // Ingreso manual: acepta la key sola o el link mágico completo
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    const desdeKey = parseCredenciales(form.key.value);
    const cred = {
      url: desdeKey.url || form.url.value.trim(),
      key: desdeKey.key || form.key.value.trim(),
    };

    btn.disabled = true;
    btn.textContent = 'Verificando…';
    try {
      await conectar(cred);
      form.key.value = '';
      toast('Conectado correctamente');
      startApp();
    } catch (err) {
      toast(`No se pudo conectar: ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Conectar';
    }
  });
}

/** Si la app se abrió con un link mágico, conecta sola y borra la key de la barra */
async function conectarDesdeLink() {
  if (!location.hash.includes('k=')) return false;
  const cred = parseCredenciales(location.href);
  history.replaceState(null, '', location.pathname + location.search);
  if (!cred.key) return false;
  try {
    await conectar(cred);
    toast('Conectado correctamente');
    return true;
  } catch (err) {
    toast(`El link no funcionó: ${err.message}`, 'error');
    return false;
  }
}


// ============================================================
//  DATOS Y PERÍODOS
// ============================================================

const st = {
  movs: [],
  metas: [],
  pres: [],
  cuentas: [],
  cuentasOk: true,
  periodo: 'mes',
  ambito: 'Personal',
  tab: 'inicio',
  mesSel: '', // mes elegido en Resumen (YYYY-MM)
  diaSel: '', // día tocado en el calendario
  tipIdx: 0,
};

const CATEGORIAS = {
  Gasto: [
    ['Supermercado', '🛒'], ['Comida', '🍽️'], ['Café', '☕'], ['Delivery', '🛵'],
    ['Transporte', '🚗'], ['Bencina', '⛽'], ['Hogar', '🏠'], ['Cuentas', '💡'],
    ['Salud', '💊'], ['Entretención', '🎬'], ['Suscripciones', '📺'], ['Ropa', '👕'],
    ['Mascota', '🐶'], ['Compras', '🛍️'], ['Transferencias', '↗️'], ['Otra', '✏️'],
  ],
  Ingreso: [
    ['Sueldo', '💼'], ['Clientes', '🏋️'], ['Transferencia', '💸'], ['Otro', '✏️'],
  ],
};
const HORMIGA_SUGERIDAS = ['Café', 'Delivery'];
const EMOJI = Object.fromEntries([...CATEGORIAS.Gasto, ...CATEGORIAS.Ingreso, ['Otros', '🏷️']]);
const emojiDe = (cat, tipo) => EMOJI[cat] || (tipo === 'Ingreso' ? '💰' : '🏷️');

const isoDe = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

function lunesDe(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

/** Rango [desde, hasta] en YYYY-MM-DD para un período. offset=-1 → período anterior */
function rango(periodo, offset = 0) {
  const hoy = new Date();
  if (periodo === 'hoy') {
    const d = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() + offset);
    return [isoDe(d), isoDe(d)];
  }
  if (periodo === 'semana') {
    const l = lunesDe(hoy);
    l.setDate(l.getDate() + offset * 7);
    const dom = new Date(l.getFullYear(), l.getMonth(), l.getDate() + 6);
    return [isoDe(l), isoDe(dom)];
  }
  const ini = new Date(hoy.getFullYear(), hoy.getMonth() + offset, 1);
  const fin = new Date(hoy.getFullYear(), hoy.getMonth() + offset + 1, 0);
  return [isoDe(ini), isoDe(fin)];
}

const ambitoDe = (m) => m.ambito || 'Personal';

/** Traspaso de una cuenta INMOV a una personal: para lo personal es sueldo */
function esSueldo(m) {
  if (m.tipo !== 'Traspaso') return false;
  const o = cuentaPorId(m.cuenta), d = cuentaPorId(m.cuentaDestino);
  return Boolean(o && d && o.ambito === 'INMOV' && d.ambito !== 'INMOV');
}

/** Movimientos de un ámbito. En Personal, el sueldo se ve como ingreso (el dato guardado no cambia) */
function deAmbito(lista, ambito) {
  if (ambito === 'Todo') return lista;
  if (ambito !== 'Personal') return lista.filter((m) => ambitoDe(m) === ambito);
  return lista.filter((m) => ambitoDe(m) === 'Personal' || esSueldo(m))
    .map((m) => (esSueldo(m) ? { ...m, tipo: 'Ingreso', categoria: 'Sueldo', sueldo: true } : m));
}

function movsDe(periodo, offset = 0, ambito = st.ambito) {
  const [a, b] = rango(periodo, offset);
  return deAmbito(st.movs.filter((m) => m.fecha >= a && m.fecha <= b), ambito);
}

/** Saldo actual = saldo inicial + movimientos registrados después de fijarlo */
function saldoCuenta(c) {
  let s = c.saldoInicial;
  for (const m of st.movs) {
    if (!m.creado || m.creado <= c.fechaInicial) continue;
    if (m.tipo === 'Traspaso') {
      if (m.cuenta === c.id) s -= m.monto;
      if (m.cuentaDestino === c.id) s += m.monto;
    } else if (m.cuenta === c.id) {
      s += m.tipo === 'Ingreso' ? m.monto : -m.monto;
    }
  }
  return s;
}

function patrimonio() {
  let total = 0, personal = 0, inmov = 0, deuda = 0, ahorro = 0, disponible = 0;
  for (const c of st.cuentas) {
    const v = saldoCuenta(c);
    total += v;
    if (c.ambito === 'INMOV') inmov += v; else personal += v;
    if (c.tipo === 'Crédito') deuda += Math.max(0, -v);
    else if (c.tipo === 'Ahorro') ahorro += v;
    else disponible += v;
  }
  return { total, personal, inmov, deuda, ahorro, disponible };
}

function totales(lista) {
  let ing = 0, gas = 0, hor = 0, nHor = 0;
  const porCat = {}, porMedio = {};
  for (const m of lista) {
    if (m.tipo === 'Traspaso') continue;
    if (m.tipo === 'Ingreso') { ing += m.monto; continue; }
    gas += m.monto;
    porCat[m.categoria] = (porCat[m.categoria] || 0) + m.monto;
    porMedio[m.medio] = (porMedio[m.medio] || 0) + m.monto;
    if (m.esHormiga) { hor += m.monto; nHor++; }
  }
  return { ing, gas, hor, nHor, bal: ing - gas, porCat, porMedio };
}

const nombreMes = () => new Intl.DateTimeFormat('es-CL', { month: 'long' }).format(new Date());
const TXT = {
  mes: { en: 'este mes', label: () => `Balance de ${nombreMes()}` },
  semana: { en: 'esta semana', label: () => 'Balance de esta semana' },
  hoy: { en: 'hoy', label: () => 'Balance de hoy' },
};

function fechaCorta(iso) {
  const hoy = isoDe(new Date());
  const ayer = isoDe(new Date(Date.now() - 86400000));
  if (iso === hoy) return 'Hoy';
  if (iso === ayer) return 'Ayer';
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'short' }).format(new Date(y, m - 1, d));
}

const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);

// ============================================================
//  THOR: consejos y alertas (con su toque pasivo-agresivo)
// ============================================================

const esAhorro = (c) => c && c.tipo === 'Ahorro';

/** Elige una frase de la lista de forma estable durante el día (no cambia en cada recarga) */
function frase(clave, opciones) {
  const semilla = `${hoyISO()}|${clave}`;
  let h = 0;
  for (const ch of semilla) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return opciones[h % opciones.length];
}

function diasRestantesMes() {
  const h = new Date();
  return new Date(h.getFullYear(), h.getMonth() + 1, 0).getDate() - h.getDate();
}

/** Plata que salió de cuentas de ahorro este mes (gastos o traspasos hacia otras cuentas) */
function salidaDeAhorro() {
  const ids = new Set(st.cuentas.filter(esAhorro).map((c) => c.id));
  if (!ids.size) return 0;
  return movsDe('mes', 0, 'Todo').reduce((s, m) => {
    if (!ids.has(m.cuenta)) return s;
    if (m.tipo === 'Gasto') return s + m.monto;
    if (m.tipo === 'Traspaso' && !ids.has(m.cuentaDestino)) return s + m.monto;
    return s;
  }, 0);
}

/** Lista de { txt, nivel } — nivel: 'alerta' (rojo), 'aviso' (naranjo), 'info' */
function consejos() {
  const p = st.periodo;
  const en = TXT[p].en;
  const t = totales(movsDe(p));
  const alertas = [], avisos = [], info = [];

  if (!st.movs.length) {
    return [{ txt: '¡Guau! Registra tu primer gasto con el botón + y te ayudo a cuidar tus lucas.', nivel: 'info' }];
  }

  // ---- Presupuestos (siempre del mes) ----
  const tm = totales(movsDe('mes', 0, 'Todo'));
  const quedan = diasRestantesMes();
  for (const b of st.pres) {
    const usado = tm.porCat[b.categoria] || 0;
    const pc = pct(usado, b.limiteMensual);
    const cat = b.categoria;
    if (pc >= 100) {
      alertas.push(frase('pres+' + cat, [
        `Te pasaste ${money(usado - b.limiteMensual)} en ${cat}. Pero tranquilo, el presupuesto era solo una sugerencia, ¿no? 🙃`,
        `${cat}: ${pc}% del presupuesto. Impresionante. No en el buen sentido.`,
        `Presupuesto de ${cat}: ${money(b.limiteMensual)}. Lo que gastaste: ${money(usado)}. Yo no digo nada… pero lo digo. 🐶`,
      ]));
    } else if (pc >= 80) {
      avisos.push(frase('pres80' + cat, [
        `Vas en el ${pc}% de ${cat} y quedan ${quedan} días del mes. Haz la matemática… yo ya la hice. 🧮`,
        `Te quedan ${money(b.limiteMensual - usado)} para ${cat}. Úsalos con sabiduría. O no, total eres adulto. 🙄`,
      ]));
    }
  }

  // ---- Ahorro protegido tocado ----
  const sacado = salidaDeAhorro();
  if (sacado > 0) {
    alertas.push(frase('ahorro', [
      `Salieron ${money(sacado)} de tu ahorro protegido este mes. Espero que haya sido una emergencia de verdad. 👀`,
      `Alguien sacó ${money(sacado)} del ahorro "que no se toca". No voy a decir quién. (Fuiste tú.) 🐾`,
    ]));
  }

  if (!t.ing && !t.gas) {
    info.push({ txt: `No hay movimientos ${en}. ¡Vas impecable! … o se te olvidó anotar. 🤨`, nivel: 'info' });
  } else {
    // ---- Gastas más de lo que entra ----
    if (p !== 'hoy' && t.bal < 0) {
      alertas.push(frase('rojo' + p + st.ambito, [
        `${en[0].toUpperCase() + en.slice(1)} gastaste ${money(-t.bal)} más de lo que entró. Not stonks 📉. Tus ahorros te miran nerviosos.`,
        `Entró ${money(t.ing)}, salió ${money(t.gas)}. Sé que las matemáticas no son lo tuyo, pero eso da negativo. 🙃`,
        `Vas ${money(-t.bal)} en rojo ${en}. Yo solo soy un perro, pero hasta yo sé que eso no se hace. 🐶`,
      ]));
    }

    // ---- Proyección del mes ----
    if (p === 'mes' && t.gas > 0 && quedan > 3) {
      const proy = Math.round((t.gas / new Date().getDate()) * (new Date().getDate() + quedan));
      if (t.ing > 0 && proy > t.ing * 1.1) {
        avisos.push(frase('proy', [
          `A este ritmo cierras el mes gastando ${money(proy)} y han entrado ${money(t.ing)}. Sin presión. 😬`,
          `Si sigues así, el mes termina en ${money(proy)} de gastos. Quedan ${quedan} días para demostrar que me equivoco.`,
        ]));
      }
    }

    // ---- Hormiga ----
    if (t.hor > 0) {
      (t.nHor >= 5 ? avisos : info).push(frase('hor' + p, [
        `${t.nHor} gastos hormiga ${en}: ${money(t.hor)}. Las hormigas te lo agradecen, tu bolsillo no. 🐜`,
        `Llevas ${money(t.hor)} en gastos hormiga ${en}. Si los bajas a la mitad, te ahorras ${money(t.hor / 2)}. Solo digo.`,
      ]));
    }

    // ---- Delivery ----
    const nDel = movsDe(p).filter((m) => m.tipo === 'Gasto' && (m.categoria === 'Delivery' || m.categoria === 'Café')).length;
    if (nDel >= 4) {
      avisos.push(frase('del' + p, [
        `${nDel} deliveries y cafés ${en}. Tu cocina preguntó por ti, le dije que estabas bien. 🍳`,
        `${nDel} pedidos ${en}. El repartidor ya te saluda por tu nombre, ¿cierto? 🛵`,
      ]));
    }

    // ---- Crédito ----
    const cred = t.porMedio['Crédito'] || 0;
    if (t.gas > 0 && pct(cred, t.gas) >= 50) {
      info.push(frase('cred' + p, [
        `El ${pct(cred, t.gas)}% de tus gastos ${en} fue con crédito. El "yo del futuro" te manda saludos. 💳`,
        `${pct(cred, t.gas)}% con tarjeta ${en}. Recuerda: la CMR no es plata extra, es plata prestada. 🙃`,
      ]));
    }

    const top = Object.entries(t.porCat).sort((a, b) => b[1] - a[1])[0];
    if (top) info.push(`Tu mayor gasto ${en} es ${top[0]}: ${money(top[1])}.`);

    if (p === 'semana') {
      const antes = totales(movsDe('semana', -1)).gas;
      if (antes > 0) {
        const dif = antes - t.gas;
        info.push(dif >= 0
          ? `Esta semana llevas ${money(dif)} menos que la semana pasada. ¿Ves que sí se puede? 🐶✨`
          : `Esta semana llevas ${money(-dif)} más que la semana pasada. Interesante decisión.`);
      }
    }
  }

  if (st.ambito === 'INMOV' && (t.ing || t.gas)) {
    info.push(`INMOV ${en}: entró ${money(t.ing)} y salió ${money(t.gas)}. ${t.bal >= 0 ? 'El negocio va en verde. Stonks 📈' : 'Ojo, el negocio va en rojo. Not stonks 📉'}`);
  }

  if (st.cuentas.length && !sacado) {
    const pt = patrimonio();
    if (pt.ahorro > 0) info.push(`Tu ahorro protegido sigue intacto: ${money(pt.ahorro)} 🔒. Así me gusta.`);
  }

  const meta = st.metas.find((m) => m.montoActual < m.montoObjetivo);
  if (meta) info.push(`Te faltan ${money(meta.montoObjetivo - meta.montoActual)} para tu meta "${meta.nombre}". ¡Tú puedes!`);
  else if (!st.metas.length) info.push('¿Y si creamos una meta de ahorro? Ve a Metas y elige para qué quieres juntar.');

  const lista = [
    ...alertas.map((txt) => ({ txt, nivel: 'alerta' })),
    ...avisos.map((txt) => ({ txt, nivel: 'aviso' })),
    ...info.map((x) => (typeof x === 'string' ? { txt: x, nivel: 'info' } : x)),
  ];
  return lista.length ? lista : [{ txt: 'Todo en orden por aquí. Sospechosamente en orden. 🤔', nivel: 'info' }];
}

function renderThor(animar = false) {
  const lista = consejos();
  const actual = lista[st.tipIdx % lista.length];
  const el = $('#thor-tip');
  el.textContent = actual.txt;
  const bubble = el.closest('.bubble');
  bubble.classList.toggle('alerta', actual.nivel === 'alerta');
  bubble.classList.toggle('aviso', actual.nivel === 'aviso');
  const n = lista.filter((x) => x.nivel !== 'info').length;
  $('#thor-name').textContent = n ? `THOR DICE · ${n} ${n === 1 ? 'aviso' : 'avisos'}` : 'THOR DICE';
  if (animar) {
    el.classList.remove('tip-in');
    void el.offsetWidth;
    el.classList.add('tip-in');
  }
}

/** Al abrir la app: si hay alertas, THOR se hace notar */
let thorAviso = '';
function avisarAlAbrir() {
  const al = consejos().filter((x) => x.nivel === 'alerta');
  if (!al.length) return;
  const clave = `${hoyISO()}|${al.length}`;
  if (thorAviso === clave) return;
  thorAviso = clave;
  toast(`🐶 THOR tiene ${al.length} ${al.length === 1 ? 'cosa' : 'cosas'} que decirte`, 'error');
  const img = $('#thor img');
  img.classList.remove('shake');
  void img.offsetWidth;
  img.classList.add('shake');
}

// ============================================================
//  PANTALLAS
// ============================================================

function renderInicio() {
  const p = st.periodo;
  const lista = movsDe(p);
  const t = totales(lista);

  $('#bal-label').textContent = TXT[p].label();
  $('#bal-total').textContent = money(t.bal);
  $('#bal-ing').textContent = money(t.ing);
  $('#bal-gas').textContent = money(t.gas);
  $('#bal-hor').textContent = money(t.hor);

  // Patrimonio (tarjeta que lleva a Cuentas)
  const ph = $('#patrimonio-home');
  if (st.cuentas.length) {
    const pt = patrimonio();
    ph.classList.remove('hidden');
    ph.innerHTML = `<div style="display:flex;flex-direction:column;gap:2px"><span class="muted xs">Disponible ${money(pt.disponible)} · Deuda ${money(pt.deuda)}</span><span class="strong">🔒 Ahorro protegido</span></div><span class="v">${money(pt.ahorro)}</span>`;
  } else {
    ph.classList.add('hidden');
  }

  // Meta destacada
  const meta = st.metas.find((m) => m.montoActual < m.montoObjetivo) || st.metas[0];
  $('#meta-home').innerHTML = meta
    ? `<button type="button" class="card meta-card" data-goto="metas" style="width:100%;text-align:left;color:inherit">
        <div class="meta-top"><span class="strong">Meta: ${escapeHtml(meta.nombre)}</span><span class="meta-pct">${meta.progreso}%</span></div>
        <div class="bar"><div style="width:${meta.progreso}%"></div></div>
        <span class="muted xs">${money(meta.montoActual)} de ${money(meta.montoObjetivo)}${meta.fechaLimite ? ' · hasta ' + escapeHtml(fechaCorta(meta.fechaLimite)) : ''}</span>
      </button>`
    : `<button type="button" class="card meta-card" data-goto="metas" style="width:100%;text-align:left;color:inherit">
        <div class="meta-top"><span class="strong">Crea tu primera meta de ahorro</span><span class="meta-pct">+</span></div>
        <span class="muted xs">Vacaciones, un auto, un fondo de emergencia… THOR te acompaña.</span>
      </button>`;

  // Movimientos del período
  $('#mov-count').textContent = lista.length ? `${lista.length} en total` : '';
  $('#mov-list').innerHTML = lista.length
    ? lista.slice(0, 40).map(movHTML).join('')
    : `<div class="empty">No hay movimientos ${TXT[p].en}.<br>Toca el botón + para agregar uno.</div>`;
}

const porSubir = (m) => (local.pendientes().some((o) => !o.error && (o.id === m.id || o.data.id === m.id))
  ? '<span title="Por subir" aria-label="Por subir">⏳ </span>' : '');

function movHTML(m) {
  if (m.tipo === 'Traspaso') {
    const o = cuentaPorId(m.cuenta), d = cuentaPorId(m.cuentaDestino);
    return `<div class="mov" data-edit="${escapeHtml(m.id)}">
      <div class="mov-ico" aria-hidden="true">↔️</div>
      <div class="mov-txt">
        <span class="t">${porSubir(m)}Traspaso${ambitoDe(m) === 'INMOV' ? '<span class="tag inmov">INMOV</span>' : ''}</span>
        <span class="s">${escapeHtml(fechaCorta(m.fecha))} · ${escapeHtml(o ? o.nombre : m.cuenta)} → ${escapeHtml(d ? d.nombre : m.cuentaDestino)}</span>
      </div>
      <span class="mov-amt neutral">${money(m.monto)}</span>
      <button type="button" class="mov-del" data-del="${escapeHtml(m.id)}" aria-label="Eliminar traspaso">✕</button>
    </div>`;
  }
  const gasto = m.tipo === 'Gasto';
  return `<div class="mov" data-edit="${escapeHtml(m.id)}">
    <div class="mov-ico" aria-hidden="true">${emojiDe(m.categoria, m.tipo)}</div>
    <div class="mov-txt">
      <span class="t">${porSubir(m)}${escapeHtml(m.categoria)}${m.esHormiga ? '<span class="badge">hormiga</span>' : ''}${ambitoDe(m) === 'INMOV' && st.ambito !== 'INMOV' ? '<span class="tag inmov">INMOV</span>' : ''}</span>
      <span class="s">${escapeHtml(fechaCorta(m.fecha))} · ${escapeHtml((cuentaPorId(m.cuenta) || {}).nombre || m.medio)}${m.descripcion ? ' · ' + escapeHtml(m.descripcion) : ''}</span>
    </div>
    <span class="mov-amt ${gasto ? 'red' : 'green'}">${gasto ? '−' : '+'}${money(m.monto)}</span>
    <button type="button" class="mov-del" data-del="${escapeHtml(m.id)}" aria-label="Eliminar movimiento">✕</button>
  </div>`;
}

// ---------- Resumen del mes y calendario ----------

const p2 = (n) => String(n).padStart(2, '0');
const mesActual = () => hoyISO().slice(0, 7);
const nombreDe = (ym, opts) => {
  const [y, m] = ym.split('-').map(Number);
  const t = new Intl.DateTimeFormat('es-CL', opts).format(new Date(y, m - 1, 1));
  return t[0].toUpperCase() + t.slice(1);
};
const mesLargo = (ym) => nombreDe(ym, { month: 'long', year: 'numeric' });
const mesMas = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
};
const corto = (n) => (n >= 999500 ? (n / 1e6).toFixed(1).replace('.', ',') + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(Math.round(n)));

/** Última fecha anotada (sin contar fechas futuras): después de ella no se sabe si hubo gastos */
const ultimaFecha = () => st.movs.reduce((a, m) => (m.fecha > a && m.fecha <= hoyISO() ? m.fecha : a), '');
/** Mes a la vista: el elegido o, si no se ha elegido, el último con movimientos */
const mesVisto = () => st.mesSel || ultimaFecha().slice(0, 7) || mesActual();
const movsMes = (ym, ambito = st.ambito) =>
  deAmbito(st.movs.filter((m) => m.fecha.slice(0, 7) === ym), ambito);

/** Movimientos que alimentan la pestaña Resumen según el período elegido */
const movsResumen = (ambito = st.ambito) => (st.periodo === 'mes' ? movsMes(mesVisto(), ambito) : movsDe(st.periodo, 0, ambito));

function irAMes(ym) {
  st.mesSel = ym;
  st.diaSel = '';
  renderResumen();
  renderStats();
  renderPres();
}

function renderResumen() {
  $('#resumen-mes').classList.toggle('hidden', st.periodo !== 'mes');
  if (st.periodo !== 'mes') return;

  const ym = mesVisto();
  const lista = movsMes(ym);
  const t = totales(lista);
  const ultima = ultimaFecha();
  const primera = st.movs.reduce((a, m) => (!a || m.fecha < a ? m.fecha : a), '');

  $('#mes-titulo').textContent = mesLargo(ym);
  $('#mes-ant').disabled = ym <= (primera.slice(0, 7) || ym);
  $('#mes-sig').disabled = ym >= mesActual();

  // ---- Gastado / no gastado ----
  const notas = [];
  if (ym === mesActual() && ultima && ultima < hoyISO()) notas.push(`Lo último anotado es del ${fechaCorta(ultima)}. Lo que vino después todavía no aparece.`);
  const sueldo = lista.reduce((s, m) => (m.sueldo ? s + m.monto : s), 0);
  if (sueldo) notas.push(`Lo que entró incluye ${money(sueldo)} que te pasaste desde INMOV (tu sueldo).`);
  const pie = notas.map((n) => `<span class="muted xs">${escapeHtml(n)}</span>`).join('');

  if (!t.ing && !t.gas) {
    $('#mes-resumen').innerHTML = `<span class="strong">Sin ingresos ni gastos anotados</span><span class="muted small">Cuando cargues este mes, aquí verás cuánto gastaste y cuánto no.</span>${pie}`;
  } else {
    const pc = pct(t.gas, t.ing);
    const usado = !t.ing ? 'No hay ingresos anotados este mes' : t.bal >= 0 ? `Gastaste el ${pc}% de lo que entró` : `Gastaste ${money(-t.bal)} más de lo que entró`;
    $('#mes-resumen').innerHTML = `
      <div class="duo">
        <div><span class="muted small">Gastado</span><span class="duo-n red">${money(t.gas)}</span></div>
        <div><span class="muted small">${t.bal >= 0 ? 'No gastado' : 'Gastado de más'}</span><span class="duo-n ${t.bal >= 0 ? 'green' : 'red'}">${money(Math.abs(t.bal))}</span></div>
      </div>
      <div class="bar ${t.bal < 0 ? 'over' : pc >= 80 ? 'warn' : ''}"><div style="width:${t.ing ? Math.min(100, pc) : 100}%"></div></div>
      <span class="small">${usado}</span>
      <div class="trio">
        <div><span class="muted xs">Entró</span><span class="green strong">${money(t.ing)}</span></div>
        <div><span class="muted xs">Hormiga</span><span class="gold strong">${money(t.hor)}</span></div>
        <div><span class="muted xs">Días sin gastar</span><span class="strong" id="dias-sin"></span></div>
      </div>${pie}`;
  }

  // ---- Calendario (parte en lunes) ----
  const [y, m] = ym.split('-').map(Number);
  const nDias = new Date(y, m, 0).getDate();
  const vacios = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const dias = {};
  lista.forEach((x) => {
    const d = (dias[x.fecha] ||= { gas: 0, ing: 0, n: 0 });
    d.n++;
    if (x.tipo === 'Gasto') d.gas += x.monto;
    if (x.tipo === 'Ingreso') d.ing += x.monto;
  });
  const max = Math.max(1, ...Object.values(dias).map((d) => d.gas));
  let sinGasto = 0, html = '<span></span>'.repeat(vacios);
  for (let i = 1; i <= nDias; i++) {
    const iso = `${ym}-${p2(i)}`;
    const d = dias[iso] || { gas: 0, ing: 0, n: 0 };
    const conDatos = iso >= primera && iso <= ultima;
    if (conDatos && !d.gas) sinGasto++;
    // La raíz suaviza: un día de arriendo no deja al resto sin color
    const fondo = d.gas ? ` style="--i:${(0.1 + 0.4 * Math.sqrt(d.gas / max)).toFixed(2)}"` : '';
    const clases = ['dia', d.gas ? 'con-gasto' : '', conDatos || d.n ? '' : 'sin-datos', iso === hoyISO() ? 'hoy' : '', iso === st.diaSel ? 'sel' : ''].filter(Boolean).join(' ');
    const voz = `${i}: ${d.gas ? 'gastaste ' + money(d.gas) : conDatos ? 'sin gastos' : 'sin datos'}${d.ing ? ', entró ' + money(d.ing) : ''}`;
    html += `<button type="button" class="${clases}" data-dia="${iso}" aria-label="${escapeHtml(voz)}" aria-pressed="${iso === st.diaSel}"${fondo}>
      <span class="dia-n">${i}</span><span class="dia-g">${d.gas ? corto(d.gas) : ''}</span>${d.ing ? '<i class="dia-i"></i>' : ''}</button>`;
  }
  $('#cal').innerHTML = html;
  if ($('#dias-sin')) $('#dias-sin').textContent = sinGasto;

  // ---- Detalle del día tocado ----
  $('#dia-detalle').classList.toggle('hidden', !st.diaSel);
  if (st.diaSel) {
    const delDia = lista.filter((x) => x.fecha === st.diaSel);
    const td = totales(delDia);
    const [dy, dm, dd] = st.diaSel.split('-').map(Number);
    $('#dia-titulo').textContent = new Intl.DateTimeFormat('es-CL', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(dy, dm - 1, dd));
    $('#dia-total').textContent = td.gas ? `Gastado ${money(td.gas)}` : '';
    $('#dia-list').innerHTML = delDia.length
      ? delDia.map(movHTML).join('')
      : `<div class="empty">${st.diaSel > ultima ? 'Aún no hay datos de este día.' : 'Sin movimientos este día.'}</div>`;
  }

  // ---- Los 12 meses del año ----
  $('#anio-titulo').textContent = `Año ${y}`;
  $('#anio').innerHTML = Array.from({ length: 12 }, (_, i) => {
    const k = `${y}-${p2(i + 1)}`;
    const tk = totales(movsMes(k));
    const hay = tk.ing || tk.gas;
    return `<button type="button" class="mes${k === ym ? ' sel' : ''}" data-mes="${k}"${k > mesActual() || k < primera.slice(0, 7) ? ' disabled' : ''}>
      <span class="mes-n">${nombreDe(k, { month: 'short' }).replace('.', '')}</span>
      ${hay ? `<span class="red">−${corto(tk.gas)}</span><span class="xs ${tk.bal >= 0 ? 'green' : 'muted'}">${tk.bal >= 0 ? 'quedó ' : 'faltó '}${corto(Math.abs(tk.bal))}</span>` : '<span class="muted">—</span>'}
    </button>`;
  }).join('');
}

function barrasHTML(obj, total) {
  const filas = Object.entries(obj).sort((a, b) => b[1] - a[1]);
  if (!filas.length) return `<div class="empty">Sin gastos ${st.periodo === 'mes' ? 'en ' + mesLargo(mesVisto()).toLowerCase() : TXT[st.periodo].en}.</div>`;
  const max = filas[0][1];
  return filas.map(([k, v]) => `<div class="stat-row">
      <div class="stat-head"><span>${emojiDe(k, 'Gasto')} ${escapeHtml(k)}</span><span class="v">${money(v)} <span class="muted xs">${pct(v, total)}%</span></span></div>
      <div class="bar"><div style="width:${pct(v, max)}%"></div></div>
    </div>`).join('');
}

function renderStats() {
  const t = totales(movsResumen());
  $('#stats-cat').innerHTML = barrasHTML(t.porCat, t.gas);
  $('#stats-medio').innerHTML = barrasHTML(t.porMedio, t.gas).replace(/🏷️ /g, '');
}

function renderMetas() {
  $('#metas-list').innerHTML = st.metas.length
    ? st.metas.map((m) => `<div class="card meta-card">
        <div class="meta-top"><h2>${escapeHtml(m.nombre)}</h2><span class="meta-pct">${m.progreso}%</span></div>
        <div class="bar"><div style="width:${m.progreso}%"></div></div>
        <div class="meta-top">
          <span class="muted xs">${money(m.montoActual)} de ${money(m.montoObjetivo)}${m.fechaLimite ? ' · hasta ' + escapeHtml(fechaCorta(m.fechaLimite)) : ''}</span>
          <button type="button" class="link-btn" data-meta-del="${escapeHtml(m.id)}">Eliminar</button>
        </div>
        <form class="meta-actions" data-abonar="${escapeHtml(m.id)}">
          <input class="input" name="monto" type="number" inputmode="numeric" min="1" placeholder="Monto a abonar" aria-label="Monto a abonar a ${escapeHtml(m.nombre)}" required />
          <button type="submit" class="btn-small gold-fill">Abonar</button>
        </form>
      </div>`).join('')
    : `<div class="card"><div class="empty">Aún no tienes metas. Crea la primera aquí abajo.</div></div>`;
}

function renderPres() {
  const ym = st.periodo === 'mes' ? mesVisto() : mesActual();
  $('#pres-titulo').textContent = `Presupuesto de ${nombreDe(ym, { month: 'long' }).toLowerCase()}`;
  const tm = totales(movsMes(ym, 'Todo'));
  $('#pres-list').innerHTML = st.pres.length
    ? st.pres.map((b) => {
        const usado = tm.porCat[b.categoria] || 0;
        const pc = pct(usado, b.limiteMensual);
        const cls = pc >= 100 ? 'over' : pc >= 80 ? 'warn' : '';
        return `<div class="stat-row">
          <div class="stat-head"><span>${emojiDe(b.categoria, 'Gasto')} ${escapeHtml(b.categoria)}</span><span class="v">${money(usado)} <span class="muted xs">/ ${money(b.limiteMensual)}</span></span></div>
          <div class="bar ${cls}"><div style="width:${Math.min(100, pc)}%"></div></div>
          <div class="stat-head"><span class="muted xs">${pc >= 100 ? 'Te pasaste por ' + money(usado - b.limiteMensual) : 'Quedan ' + money(b.limiteMensual - usado)}</span>
          <button type="button" class="link-btn" data-pres-del="${escapeHtml(b.categoria)}">Quitar</button></div>
        </div>`;
      }).join('')
    : `<div class="empty">Sin límites todavía.</div>`;

  const cats = new Set(CATEGORIAS.Gasto.map((c) => c[0]).filter((c) => c !== 'Otra'));
  st.movs.forEach((m) => m.tipo === 'Gasto' && cats.add(m.categoria));
  $('#pres-cat').innerHTML = [...cats].map((c) => `<option>${escapeHtml(c)}</option>`).join('');
}

const TIPO_ICO = { Billetera: '👛', Ahorro: '🏦', Negocio: '🏋️', 'Crédito': '💳', 'Inversión': '📈' };

function renderCuentas() {
  const pt = patrimonio();
  $('#patri-ahorro').textContent = money(pt.ahorro);
  $('#patri-disponible').textContent = money(pt.disponible);
  $('#patri-deuda').textContent = money(pt.deuda);
  $('#patri-neto').textContent = money(pt.total);
  $('#patri-ahorro-estado').textContent = salidaDeAhorro() > 0
    ? `Este mes salieron ${money(salidaDeAhorro())} del ahorro 👀`
    : 'Intacto este mes. Bien ahí. 🐶';
  if (!st.cuentasOk) {
    $('#cuentas-list').innerHTML = `<div class="card"><div class="empty">Para ver tus cuentas, actualiza el Code.gs en Google Apps Script (te dejé los pasos).</div></div>`;
    return;
  }
  $('#cuentas-list').innerHTML = st.cuentas.length
    ? st.cuentas.map((c) => {
        const v = saldoCuenta(c);
        return `<div class="card cuenta-card">
          <div class="cuenta-top">
            <div class="mov-ico" aria-hidden="true">${TIPO_ICO[c.tipo] || '🏦'}</div>
            <div class="mov-txt">
              <span class="t">${escapeHtml(c.nombre)}${c.ambito === 'INMOV' ? '<span class="tag inmov">INMOV</span>' : ''}</span>
              <span class="s">${escapeHtml(c.tipo)}</span>
            </div>
            <span class="cuenta-saldo ${v < 0 ? 'red' : ''}">${money(v)}</span>
          </div>
          ${c.tipo === 'Crédito' ? `<button type="button" class="btn-gold" data-pagar="${escapeHtml(c.id)}">Pagar tarjeta</button>` : ''}
          <form class="meta-actions" data-ajustar="${escapeHtml(c.id)}">
            <input class="input" name="saldo" type="number" inputmode="numeric" placeholder="Saldo real hoy" aria-label="Saldo real de ${escapeHtml(c.nombre)}" required />
            <button type="submit" class="btn-small">Ajustar</button>
          </form>
          <div class="stat-head"><span class="muted xs">${c.tipo === 'Crédito' ? 'Saldo negativo = lo que debes' : 'Ajusta si no calza con tu banco'}</span>
            <button type="button" class="link-btn" data-cuenta-del="${escapeHtml(c.id)}">Eliminar</button></div>
        </div>`;
      }).join('')
    : `<div class="card"><div class="empty">Aún no tienes cuentas. Agrega la primera aquí abajo.</div></div>`;
}

function renderTodo() {
  renderCuentas();
  renderThor();
  renderInicio();
  renderResumen();
  renderStats();
  renderMetas();
  renderPres();
}

// ============================================================
//  NAVEGACIÓN
// ============================================================

const TITULOS = { inicio: 'Pesito', stats: 'Resumen', cuentas: 'Mis cuentas', metas: 'Metas de ahorro', presupuesto: 'Gastos y límites' };

function irA(tab) {
  st.tab = tab;
  const visibles = tab === 'stats' ? ['tab-stats', 'tab-presupuesto'] : [`tab-${tab}`];
  document.querySelectorAll('[data-tab]').forEach((el) => el.classList.toggle('hidden', !visibles.includes(el.id)));
  document.querySelectorAll('.tabbar [data-goto]').forEach((b) => b.classList.toggle('active', b.dataset.goto === tab));
  $('#periodos').classList.toggle('hidden', !(tab === 'inicio' || tab === 'stats'));
  $('#ambitos').classList.toggle('hidden', !(tab === 'inicio' || tab === 'stats'));
  $('#titulo').textContent = TITULOS[tab];
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function saludo() {
  const h = new Date().getHours();
  return h < 12 ? 'Buenos días, Nico' : h < 20 ? 'Buenas tardes, Nico' : 'Buenas noches, Nico';
}

// ============================================================
//  CARGA
// ============================================================

let refrescando = false;
let sinRed = false;

/** Pinta lo guardado en el teléfono (incluye lo que falta por subir) */
function pintarLocal() {
  const d = local.datos();
  st.movs = d.movs;
  st.metas = d.metas;
  st.pres = d.pres;
  st.cuentas = d.cuentas;
  st.cuentasOk = d.cuentasOk;
  if (local.hayCopia() || local.pendientes().length) renderTodo();
  pintarEstado();
}

function pintarEstado() {
  const cola = local.pendientes();
  const errores = cola.filter((o) => o.error).length;
  const n = cola.length - errores;
  const partes = [];
  if (sinRed) partes.push('Sin internet');
  if (n) partes.push(`${n} ${n === 1 ? 'cambio guardado' : 'cambios guardados'} en el teléfono, por subir`);
  else if (sinRed) partes.push('puedes seguir anotando');
  if (errores) partes.push(`${errores} con error (toca para revisar)`);
  const el = $('#sync-estado');
  el.textContent = partes.join(' · ');
  el.classList.toggle('hidden', !partes.length);
  el.classList.toggle('error', errores > 0);
}

const NOMBRES = {
  addMovimiento: 'Nuevo movimiento', updateMovimiento: 'Editar movimiento', deleteMovimiento: 'Borrar movimiento',
  setPresupuesto: 'Límite', deletePresupuesto: 'Quitar límite', addMeta: 'Nueva meta', abonarMeta: 'Abono a meta',
  deleteMeta: 'Borrar meta', addCuenta: 'Nueva cuenta', updateCuenta: 'Ajustar cuenta', deleteCuenta: 'Borrar cuenta',
};

function renderErrores() {
  $('#sync-errores').innerHTML = local.pendientes().filter((o) => o.error).map((o) => {
    const x = o.data;
    const detalle = [x.categoria || x.nombre, x.monto ? money(x.monto) : '', x.fecha].filter(Boolean).join(' · ');
    return `<div class="stat-row"><span class="strong">${NOMBRES[o.accion]}${detalle ? ': ' + escapeHtml(detalle) : ''}</span>
      <span class="muted xs">${escapeHtml(o.error)}</span>
      <div class="stat-head"><button type="button" class="link-btn" data-reintentar="${o.uid}">Reintentar</button>
      <button type="button" class="link-btn" data-descartar="${o.uid}">Descartar</button></div></div>`;
  }).join('');
}

async function refresh(manual = false) {
  pintarLocal();
  if (!isConfigured()) return;
  if (refrescando) { local.sincronizar().catch(() => {}); return; }
  refrescando = true;
  const btn = $('#btn-refresh');
  btn.classList.add('spinning');
  btn.disabled = true;
  const minimo = new Promise((r) => setTimeout(r, manual ? 700 : 0));
  try {
    const [res] = await Promise.all([local.sincronizar(), minimo]);
    sinRed = false;
    pintarLocal();
    if (res.rechazados) toast('Un cambio no se pudo subir. Toca el aviso para revisarlo.', 'error');
    else if (manual) toast('Actualizado');
    else setTimeout(avisarAlAbrir, 600);
  } catch (err) {
    if (err.message === 'No autorizado') {
      toast(err.message, 'error');
      logout();
    } else {
      sinRed = true;
      pintarLocal();
      if (!local.hayCopia()) toast('Necesito internet la primera vez para traer tus datos', 'error');
      else if (manual) toast('Sin conexión. Ves lo guardado en el teléfono.', 'error');
    }
  } finally {
    btn.classList.remove('spinning');
    btn.disabled = false;
    refrescando = false;
  }
}

/** Guarda un cambio en el teléfono y trata de subirlo */
function cambiar(accion, data) {
  local.guardar(accion, data);
  refresh();
}

// ============================================================
//  HOJAS (nuevo movimiento, ajustes)
// ============================================================

function abrir(id) {
  $(id).classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}
function cerrar(id) {
  $(id).classList.add('hidden');
  document.body.style.overflow = '';
}

function cuentaPorId(id) { return st.cuentas.find((c) => c.id === id); }
function cuentaDefault() {
  return (st.cuentas.find((c) => c.tipo === 'Billetera') || st.cuentas[0] || {}).id || '';
}

function chipsCuentas(cont, seleccion, excluir) {
  $(cont).innerHTML = st.cuentas.filter((c) => c.id !== excluir).map((c) =>
    `<button type="button" class="chip${c.id === seleccion ? ' active' : ''}" data-cuenta="${escapeHtml(c.id)}">${escapeHtml(c.nombre)}</button>`).join('');
}

/** Elegir cuenta: ajusta medio (CMR = Crédito) y si es de INMOV */
function setCuenta(id) {
  const form = $('#mov-form');
  form.cuenta.value = id;
  const c = cuentaPorId(id);
  if (c) {
    form.esInmov.checked = c.ambito === 'INMOV';
    if (c.tipo === 'Crédito') setMedio('Crédito');
    else if (form.medio.value === 'Crédito') setMedio('Débito');
  }
  chipsCuentas('#cuenta-chips', id);
  if (form.tipo.value === 'Traspaso') {
    if (form.cuentaDestino.value === id) form.cuentaDestino.value = '';
    chipsCuentas('#destino-chips', form.cuentaDestino.value, id);
  }
}

function setMedio(medio) {
  const form = $('#mov-form');
  form.medio.value = medio;
  document.querySelectorAll('#medio-chips .chip').forEach((c) => c.classList.toggle('active', c.dataset.medio === medio));
}

function setTipo(tipo) {
  const form = $('#mov-form');
  form.tipo.value = tipo;
  const tras = tipo === 'Traspaso';
  document.querySelectorAll('#tipo-seg button').forEach((b) => b.classList.toggle('active', b.dataset.tipo === tipo));
  $('#hormiga-row').classList.toggle('hidden', tipo !== 'Gasto');
  $('#cat-field').classList.toggle('hidden', tras);
  $('#medio-field').classList.toggle('hidden', tras);
  $('#inmov-row').classList.toggle('hidden', tras);
  $('#destino-field').classList.toggle('hidden', !tras);
  $('#cuenta-field').classList.toggle('hidden', !st.cuentas.length);
  $('#cuenta-label').textContent = tras ? 'Desde' : tipo === 'Ingreso' ? 'Llega a la cuenta' : 'Sale de la cuenta';
  if (tipo !== 'Gasto') form.esHormiga.checked = false;
  form.cuentaDestino.value = '';
  renderChips();
  setCuenta(form.cuenta.value || cuentaDefault());
}

function renderChips() {
  const form = $('#mov-form');
  const lista = CATEGORIAS[form.tipo.value] || CATEGORIAS.Gasto;
  $('#cat-chips').innerHTML = lista.map(([n, e]) =>
    `<button type="button" class="chip" data-cat="${escapeHtml(n)}"><span aria-hidden="true">${e}</span>${escapeHtml(n)}</button>`).join('');
  form.categoria.value = '';
  $('#cat-otra').classList.add('hidden');
  $('#cat-otra').value = '';
}

function resetMovForm(tipo = 'Gasto') {
  const form = $('#mov-form');
  st.editando = '';
  $('#mov-titulo').textContent = 'Nuevo movimiento';
  form.reset();
  form.fecha.value = hoyISO();
  form.cuenta.value = '';
  setMedio('Débito');
  setTipo(tipo);
}

/** Tocar un movimiento: abrirlo para corregirlo */
function abrirEdicion(id) {
  const m = st.movs.find((x) => x.id === id);
  if (!m) return;
  const form = $('#mov-form');
  resetMovForm(m.tipo);
  st.editando = id;
  $('#mov-titulo').textContent = 'Editar movimiento';
  form.cuenta.value = m.cuenta || '';
  chipsCuentas('#cuenta-chips', m.cuenta);
  if (m.tipo === 'Traspaso') {
    form.cuentaDestino.value = m.cuentaDestino;
    chipsCuentas('#destino-chips', m.cuentaDestino, m.cuenta);
  } else {
    const chip = [...document.querySelectorAll('#cat-chips .chip')].find((c) => c.dataset.cat === m.categoria);
    form.categoria.value = m.categoria;
    if (chip) chip.classList.add('active');
    else {
      $('#cat-otra').classList.remove('hidden');
      $('#cat-otra').value = m.categoria;
    }
    setMedio(m.medio);
  }
  form.monto.value = m.monto;
  form.fecha.value = m.fecha;
  form.descripcion.value = m.descripcion || '';
  form.esHormiga.checked = Boolean(m.esHormiga);
  form.esInmov.checked = ambitoDe(m) === 'INMOV';
  abrir('#sheet-mov');
}

/** "Pagar tarjeta": un traspaso hacia la tarjeta, con todo listo */
function abrirPagoTarjeta(idTarjeta) {
  const form = $('#mov-form');
  const t = cuentaPorId(idTarjeta);
  resetMovForm('Traspaso');
  if (form.cuenta.value === idTarjeta) setCuenta((st.cuentas.find((c) => c.id !== idTarjeta && c.tipo === 'Billetera') || {}).id || '');
  form.cuentaDestino.value = idTarjeta;
  chipsCuentas('#destino-chips', idTarjeta, form.cuenta.value);
  form.descripcion.value = `Pago ${t ? t.nombre : 'tarjeta'}`;
  $('#mov-titulo').textContent = 'Pagar tarjeta';
  $('#cuenta-label').textContent = '¿Desde qué cuenta pagaste?';
  abrir('#sheet-mov');
  setTimeout(() => form.monto.focus(), 250);
}

function initMovSheet() {
  const form = $('#mov-form');
  resetMovForm();

  $('#btn-nuevo').addEventListener('click', () => {
    resetMovForm();
    abrir('#sheet-mov');
    setTimeout(() => form.monto.focus(), 250);
  });
  $('#btn-traspaso').addEventListener('click', () => {
    resetMovForm('Traspaso');
    abrir('#sheet-mov');
  });

  $('#tipo-seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tipo]');
    if (b) setTipo(b.dataset.tipo);
  });

  $('#cuenta-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cuenta]');
    if (b) setCuenta(b.dataset.cuenta);
  });
  $('#destino-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cuenta]');
    if (!b) return;
    form.cuentaDestino.value = b.dataset.cuenta;
    chipsCuentas('#destino-chips', b.dataset.cuenta, form.cuenta.value);
  });

  $('#cat-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    document.querySelectorAll('#cat-chips .chip').forEach((c) => c.classList.toggle('active', c === chip));
    const cat = chip.dataset.cat;
    const otra = cat === 'Otra' || cat === 'Otro';
    $('#cat-otra').classList.toggle('hidden', !otra);
    if (otra) {
      form.categoria.value = '';
      $('#cat-otra').focus();
    } else {
      form.categoria.value = cat;
      if (form.tipo.value === 'Gasto' && HORMIGA_SUGERIDAS.includes(cat)) form.esHormiga.checked = true;
    }
  });
  $('#cat-otra').addEventListener('input', (e) => { form.categoria.value = e.target.value.trim(); });

  $('#medio-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-medio]');
    if (chip) setMedio(chip.dataset.medio);
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const tras = form.tipo.value === 'Traspaso';
    const mov = {
      fecha: form.fecha.value,
      tipo: form.tipo.value,
      categoria: tras ? 'Traspaso' : form.categoria.value,
      medio: tras ? 'Transferencia' : form.medio.value,
      monto: Number(form.monto.value),
      descripcion: form.descripcion.value,
      esHormiga: form.esHormiga.checked,
      cuenta: form.cuenta.value,
      cuentaDestino: tras ? form.cuentaDestino.value : '',
      ambito: form.esInmov.checked ? 'INMOV' : 'Personal',
    };
    if (!(mov.monto > 0)) return toast('Ingresa un monto mayor a 0', 'error');
    if (!mov.categoria) return toast('Elige una categoría', 'error');
    if (tras && (!mov.cuenta || !mov.cuentaDestino)) return toast('Elige la cuenta de origen y la de destino', 'error');
    if (tras) {
      const o = cuentaPorId(mov.cuenta), d = cuentaPorId(mov.cuentaDestino);
      if (!mov.descripcion) mov.descripcion = `${o ? o.nombre : ''} → ${d ? d.nombre : ''}`;
      mov.ambito = (o && o.ambito === 'INMOV') || (d && d.ambito === 'INMOV') ? 'INMOV' : 'Personal';
    }

    const editando = st.editando;
    const msg = editando ? 'Cambios guardados' : tras && (cuentaPorId(mov.cuentaDestino) || {}).tipo === 'Crédito' ? 'Pago de tarjeta guardado. La deuda bajó' : tras ? 'Traspaso guardado' : mov.tipo === 'Gasto' ? 'Gasto guardado' : 'Ingreso guardado';
    st.tipIdx = 0;
    cerrar('#sheet-mov');
    cambiar(editando ? 'updateMovimiento' : 'addMovimiento', editando ? { id: editando, ...mov } : mov);
    toast(msg);
  });
}

/** Botones que piden un segundo toque para confirmar (sin ventanas emergentes) */
function confirmarDosToques(btn, textoConfirmar) {
  if (btn.dataset.armed) return true;
  btn.dataset.armed = '1';
  const original = btn.textContent;
  btn.textContent = textoConfirmar;
  btn.classList.add('confirm');
  setTimeout(() => {
    if (!btn.isConnected) return;
    delete btn.dataset.armed;
    btn.textContent = original;
    btn.classList.remove('confirm');
  }, 3000);
  return false;
}

function initAcciones() {
  // Movimientos: tocar para editar, ✕ para borrar
  ['#mov-list', '#dia-list'].forEach((sel) => $(sel).addEventListener('click', (e) => {
    const btn = e.target.closest('[data-del]');
    if (btn) {
      if (!confirmarDosToques(btn, '¿Borrar?')) return;
      cambiar('deleteMovimiento', { id: btn.dataset.del });
      toast('Movimiento eliminado');
      return;
    }
    const fila = e.target.closest('[data-edit]');
    if (fila) abrirEdicion(fila.dataset.edit);
  }));

  // Resumen: cambiar de mes y tocar un día
  $('#mes-ant').addEventListener('click', () => irAMes(mesMas(mesVisto(), -1)));
  $('#mes-sig').addEventListener('click', () => irAMes(mesMas(mesVisto(), 1)));
  $('#anio').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mes]');
    if (!b) return;
    irAMes(b.dataset.mes);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('#cal').addEventListener('click', (e) => {
    const b = e.target.closest('[data-dia]');
    if (!b) return;
    st.mesSel = mesVisto();
    st.diaSel = st.diaSel === b.dataset.dia ? '' : b.dataset.dia;
    renderResumen();
    if (st.diaSel) $('#dia-detalle').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });

  // Metas: abonar y eliminar
  $('#metas-list').addEventListener('submit', (e) => {
    const f = e.target.closest('[data-abonar]');
    if (!f) return;
    e.preventDefault();
    const monto = Number(f.monto.value);
    if (!(monto > 0)) return;
    cambiar('abonarMeta', { id: f.dataset.abonar, monto });
    toast(`¡${money(monto)} abonados! THOR está orgulloso`);
  });
  $('#metas-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-meta-del]');
    if (!btn || !confirmarDosToques(btn, '¿Seguro?')) return;
    cambiar('deleteMeta', { id: btn.dataset.metaDel });
    toast('Meta eliminada');
  });
  $('#meta-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const data = {
      nombre: f.nombre.value.trim(),
      montoObjetivo: Number(f.montoObjetivo.value),
      montoActual: Number(f.montoActual.value || 0),
      fechaLimite: f.fechaLimite.value || '',
    };
    if (!data.nombre) return toast('La meta necesita un nombre', 'error');
    cambiar('addMeta', data);
    f.reset();
    toast('Meta creada');
  });

  // Cuentas: ajustar saldo, eliminar, agregar
  $('#cuentas-list').addEventListener('submit', (e) => {
    const f = e.target.closest('[data-ajustar]');
    if (!f) return;
    e.preventDefault();
    cambiar('updateCuenta', { id: f.dataset.ajustar, saldoInicial: Number(f.saldo.value) });
    toast('Saldo ajustado');
  });
  $('#cuentas-list').addEventListener('click', (e) => {
    const pagar = e.target.closest('[data-pagar]');
    if (pagar) return abrirPagoTarjeta(pagar.dataset.pagar);
    const btn = e.target.closest('[data-cuenta-del]');
    if (!btn || !confirmarDosToques(btn, '¿Seguro?')) return;
    cambiar('deleteCuenta', { id: btn.dataset.cuentaDel });
    toast('Cuenta eliminada');
  });
  $('#cuenta-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const data = { nombre: f.nombre.value.trim(), tipo: f.tipo.value, ambito: f.ambito.value, saldoInicial: Number(f.saldo.value || 0) };
    if (!data.nombre) return toast('La cuenta necesita un nombre', 'error');
    cambiar('addCuenta', data);
    f.reset();
    toast('Cuenta agregada');
  });

  // Presupuesto
  $('#pres-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    cambiar('setPresupuesto', { categoria: f.categoria.value, limiteMensual: Number(f.limite.value) });
    f.limite.value = '';
    toast('Límite guardado');
  });
  $('#pres-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pres-del]');
    if (!btn || !confirmarDosToques(btn, '¿Seguro?')) return;
    cambiar('deletePresupuesto', { categoria: btn.dataset.presDel });
    toast('Límite quitado');
  });

  // Estado de sincronización y cambios con error
  $('#sync-estado').addEventListener('click', () => {
    if (!local.pendientes().some((o) => o.error)) return refresh(true);
    renderErrores();
    abrir('#sheet-ajustes');
  });
  $('#sync-errores').addEventListener('click', (e) => {
    const r = e.target.closest('[data-reintentar]');
    const d = e.target.closest('[data-descartar]');
    if (r) local.reintentar(r.dataset.reintentar);
    else if (d && confirmarDosToques(d, '¿Descartar?')) local.descartar(d.dataset.descartar);
    else return;
    renderErrores();
    refresh();
  });
  window.addEventListener('online', () => refresh());
  window.addEventListener('offline', () => { sinRed = true; pintarEstado(); });
  setInterval(() => {
    if (document.visibilityState === 'visible' && local.pendientes().some((o) => !o.error)) refresh();
  }, 30000);
}

// ============================================================
//  SESIÓN Y ARRANQUE
// ============================================================

function logout() {
  clearConfig();
  cerrar('#sheet-ajustes');
  showView('view-setup');
}

function startApp() {
  showView('view-app');
  $('#saludo').textContent = saludo();
  irA('inicio');
  refresh();
}

// ---------- Actualización automática ----------
const APP_VERSION = '12';

/** Si GitHub tiene una versión más nueva, recarga la app saltándose lo guardado */
async function revisarVersion() {
  try {
    const r = await fetch(`version.json?ts=${Date.now()}`, { cache: 'no-store' });
    const { v } = await r.json();
    if (v && v !== APP_VERSION && sessionStorage.getItem('pesito_reload') !== v) {
      sessionStorage.setItem('pesito_reload', v);
      toast('Actualizando Pesito…');
      setTimeout(() => location.replace(`${location.pathname}?v=${v}`), 400);
    }
  } catch { /* sin internet: seguimos con la versión actual */ }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  revisarVersion();
  if (isConfigured()) refresh();
});

document.addEventListener('DOMContentLoaded', async () => {
  revisarVersion();
  initSetup();
  initMovSheet();
  initAcciones();

  // Sin zoom con pellizco
  ['gesturestart', 'gesturechange'].forEach((ev) =>
    document.addEventListener(ev, (e) => e.preventDefault(), { passive: false }));

  // Navegación (barra inferior y tarjetas con data-goto)
  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-goto]');
    if (g) irA(g.dataset.goto);
  });

  // Pestañas Mes / Semana / Hoy
  $('#periodos').addEventListener('click', (e) => {
    const b = e.target.closest('[data-periodo]');
    if (!b) return;
    st.periodo = b.dataset.periodo;
    st.tipIdx = 0;
    document.querySelectorAll('#periodos button').forEach((x) => x.classList.toggle('active', x === b));
    renderTodo();
    renderThor(true);
  });

  // Personal / INMOV / Todo
  $('#ambitos').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ambito]');
    if (!b) return;
    st.ambito = b.dataset.ambito;
    st.tipIdx = 0;
    document.querySelectorAll('#ambitos button').forEach((x) => x.classList.toggle('active', x === b));
    renderTodo();
    renderThor(true);
  });

  // THOR: tocar para otro consejo
  $('#thor').addEventListener('click', () => {
    st.tipIdx++;
    renderThor(true);
  });

  // Hojas: cerrar con ✕ o tocando fuera
  document.querySelectorAll('.sheet-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => {
      if (e.target === bd || e.target.closest('[data-close]')) cerrar('#' + bd.id);
    });
  });

  $('#btn-refresh').addEventListener('click', () => refresh(true));
  $('#btn-ajustes').addEventListener('click', () => { renderErrores(); abrir('#sheet-ajustes'); });
  $('#btn-logout').addEventListener('click', (e) => {
    const n = local.pendientes().length;
    if (n && !confirmarDosToques(e.currentTarget, `Se perderán ${n} cambios sin subir. ¿Seguro?`)) return;
    local.borrarCopia();
    logout();
  });
  $('#btn-link').addEventListener('click', async () => {
    const link = linkMagico();
    if (!link) return toast('Conéctate primero', 'error');
    (await copiarTexto(link))
      ? toast('Link copiado. Guárdalo en un lugar privado.')
      : toast('No se pudo copiar el link', 'error');
  });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});

  await conectarDesdeLink();
  isConfigured() ? startApp() : showView('view-setup');
});
