/**
 * offline.js — Guarda los datos en el teléfono y sube los cambios cuando hay internet.
 * Vista = última copia del servidor (base) + cambios pendientes (cola).
 */
import { api, getConfig, ApiError } from './api.js';

const K_BASE = 'cf_datos_v1';
const K_COLA = 'cf_cola_v1';

const leer = (k, def) => {
  try { return JSON.parse(localStorage.getItem(k)) || def; } catch { return def; }
};
const escribir = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const copia = (v) => JSON.parse(JSON.stringify(v));
const vacia = () => ({ movs: [], metas: [], pres: [], cuentas: [], cuentasOk: true, fecha: 0 });

export const esTemporal = (id) => typeof id === 'string' && id.startsWith('tmp-');
const CREAN = ['addMovimiento', 'addMeta', 'addCuenta'];
const idMap = {}; // id temporal → id real, mientras la app está abierta

export const pendientes = () => leer(K_COLA, []);
export const hayCopia = () => Boolean(leer(K_BASE, null));

/** Aplica un cambio sobre un juego de datos */
function aplicar(d, op) {
  const x = op.data;
  const marca = `9-${String(op.ts).padStart(15, '0')}`; // siempre posterior a las fechas del servidor
  const progreso = (m) => { m.progreso = m.montoObjetivo > 0 ? Math.min(100, Math.round((m.montoActual / m.montoObjetivo) * 100)) : 0; };
  const quitar = (lista, id) => lista.filter((e) => e.id !== id);
  const buscar = (lista, id) => lista.find((e) => e.id === id);

  switch (op.accion) {
    case 'addMovimiento':
      if (!buscar(d.movs, op.id)) d.movs.push({ ...x, id: op.id, creado: marca });
      break;
    case 'updateMovimiento': { const m = buscar(d.movs, x.id); if (m) Object.assign(m, x); break; }
    case 'deleteMovimiento': d.movs = quitar(d.movs, x.id); break;
    case 'setPresupuesto': {
      const p = d.pres.find((e) => e.categoria === x.categoria);
      if (p) p.limiteMensual = x.limiteMensual; else d.pres.push({ ...x });
      break;
    }
    case 'deletePresupuesto': d.pres = d.pres.filter((e) => e.categoria !== x.categoria); break;
    case 'addMeta':
      if (!buscar(d.metas, op.id)) { const m = { ...x, id: op.id }; progreso(m); d.metas.push(m); }
      break;
    case 'abonarMeta': { const m = buscar(d.metas, x.id); if (m) { m.montoActual = Math.max(0, m.montoActual + x.monto); progreso(m); } break; }
    case 'deleteMeta': d.metas = quitar(d.metas, x.id); break;
    case 'addCuenta':
      if (!buscar(d.cuentas, op.id)) d.cuentas.push({ ...x, id: op.id, fechaInicial: marca });
      break;
    case 'updateCuenta': {
      const c = buscar(d.cuentas, x.id);
      if (c) { Object.assign(c, x); if (x.saldoInicial !== undefined) c.fechaInicial = marca; }
      break;
    }
    case 'deleteCuenta': d.cuentas = quitar(d.cuentas, x.id); break;
  }
  d.movs.sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0));
}

/** Datos para mostrar: copia del servidor + cambios por subir */
export function datos() {
  const d = copia(leer(K_BASE, vacia()));
  pendientes().filter((op) => !op.error).forEach((op) => aplicar(d, op));
  return d;
}

let ultimoTs = 0;
/** Registra un cambio. Queda guardado en el teléfono de inmediato. */
export function guardar(accion, data) {
  const limpio = copia(data);
  ['id', 'cuenta', 'cuentaDestino'].forEach((k) => { if (idMap[limpio[k]]) limpio[k] = idMap[limpio[k]]; });
  ultimoTs = Math.max(Date.now(), ultimoTs + 1);
  const op = { uid: `${ultimoTs}-${Math.random().toString(36).slice(2, 7)}`, ts: ultimoTs, accion, data: limpio };
  if (CREAN.includes(accion)) op.id = `tmp-${op.uid}`;
  escribir(K_COLA, [...pendientes(), op]);
}

const cambiarOp = (uid, cambios) => escribir(K_COLA, pendientes().map((o) => (o.uid === uid ? { ...o, ...cambios } : o)));
const sacarOp = (uid) => escribir(K_COLA, pendientes().filter((o) => o.uid !== uid));
const usaId = (op, id) => [op.data.id, op.data.cuenta, op.data.cuentaDestino].includes(id);

/** Descarta un cambio (y los que dependían de él) */
export function descartar(uid) {
  const cola = pendientes();
  const op = cola.find((o) => o.uid === uid);
  if (!op) return;
  escribir(K_COLA, cola.filter((o) => o.uid !== uid && !(op.id && usaId(o, op.id))));
}
export const reintentar = (uid) => cambiarOp(uid, { error: '' });
export function borrarCopia() {
  localStorage.removeItem(K_BASE);
  localStorage.removeItem(K_COLA);
}

// ---------- Envío ----------

/** ¿El envío anterior llegó aunque no recibimos respuesta? Evita duplicados. */
async function yaEnviado(op) {
  const x = op.data;
  const base = leer(K_BASE, vacia());
  const nuevo = (lista, conocidos, campos) => lista.find((r) => !conocidos.some((c) => c.id === r.id)
    && campos.every((k) => String(r[k] ?? '') === String(x[k] ?? '')));
  if (op.accion === 'addMovimiento') {
    return nuevo(await api.getMovimientos(), base.movs, ['fecha', 'tipo', 'categoria', 'monto', 'descripcion', 'cuenta', 'cuentaDestino', 'ambito']);
  }
  if (op.accion === 'addMeta') return nuevo(await api.getAhorros(), base.metas, ['nombre', 'montoObjetivo']);
  if (op.accion === 'addCuenta') return nuevo(await api.getCuentas(), base.cuentas, ['nombre', 'tipo', 'ambito']);
  if (op.accion === 'abonarMeta' && op.antes !== undefined) {
    const m = (await api.getAhorros()).find((e) => e.id === x.id);
    return m && m.montoActual === Math.max(0, op.antes + x.monto) ? m : null;
  }
  return null;
}

function enviar(op) {
  const x = op.data;
  switch (op.accion) {
    case 'deleteMovimiento': return api.deleteMovimiento(x.id);
    case 'setPresupuesto': return api.setPresupuesto(x.categoria, x.limiteMensual);
    case 'deletePresupuesto': return api.deletePresupuesto(x.categoria);
    case 'abonarMeta': return api.abonarMeta(x.id, x.monto);
    case 'deleteMeta': return api.deleteMeta(x.id);
    case 'deleteCuenta': return api.deleteCuenta(x.id);
    default: return api[op.accion](x);
  }
}

/** Errores pasajeros: se reintenta solo más tarde */
const pasajero = (err) => !(err instanceof ApiError) || /error de red|lock|timeout|time out|too many|demasiad|servic/i.test(err.message);

/** Guarda en la base un cambio ya confirmado y reemplaza su id temporal */
function confirmar(op, idReal) {
  const base = leer(K_BASE, vacia());
  if (op.id && idReal) {
    idMap[op.id] = idReal;
    escribir(K_COLA, pendientes().map((o) => {
      const data = { ...o.data };
      ['id', 'cuenta', 'cuentaDestino'].forEach((k) => { if (data[k] === op.id) data[k] = idReal; });
      return { ...o, data };
    }));
  }
  aplicar(base, { ...op, id: idReal || op.id });
  escribir(K_BASE, base);
  sacarOp(op.uid);
}

async function subir() {
  let rechazados = 0;
  for (;;) {
    // El primer cambio listo para enviarse (los que esperan a otro con error se saltan)
    const op = pendientes().find((o) => !o.error && !['id', 'cuenta', 'cuentaDestino'].some((k) => esTemporal(o.data[k])));
    if (!op) return rechazados;
    try {
      if (op.intentado) {
        const hecho = await yaEnviado(op);
        if (hecho) { confirmar(op, op.id ? hecho.id : undefined); continue; }
      }
      if (op.accion === 'abonarMeta') {
        const m = (await api.getAhorros()).find((e) => e.id === op.data.id);
        if (m) { op.antes = m.montoActual; cambiarOp(op.uid, { antes: op.antes }); }
      }
      cambiarOp(op.uid, { intentado: true });
      const r = await enviar(op);
      confirmar(op, op.id ? r && r.id : undefined);
    } catch (err) {
      if (err.message === 'No autorizado' || pasajero(err)) throw err;
      // Borrar algo que ya no existe cuenta como hecho
      if (op.accion.startsWith('delete') && /no se encontr|no existe/i.test(err.message)) { confirmar(op); continue; }
      cambiarOp(op.uid, { error: err.message, intentado: false });
      rechazados++;
    }
  }
}

async function descargar() {
  let cuentasOk = true;
  const cuentas = api.getCuentas().catch((err) => {
    if (!/acción get no válida/i.test(err.message)) throw err;
    cuentasOk = false;
    return [];
  });
  const [movs, metas, pres, c] = await Promise.all([api.getMovimientos(), api.getAhorros(), api.getPresupuesto(), cuentas]);
  if (!getConfig()) return;
  escribir(K_BASE, { movs, metas, pres, cuentas: c, cuentasOk, fecha: Date.now() });
}

let enCurso = null;
let repetir = false;
/** Sube lo pendiente y descarga los datos. Nunca corre dos veces a la vez. */
export function sincronizar() {
  if (enCurso) { repetir = true; return enCurso; }
  enCurso = (async () => {
    let rechazados = 0;
    do {
      repetir = false;
      rechazados += await subir();
      await descargar();
    } while (repetir);
    return { rechazados };
  })().finally(() => { enCurso = null; });
  return enCurso;
}
