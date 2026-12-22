// Motor de la versión pública del visor: hace en el navegador lo mismo que
// mi-app/motor/visor.py (_consultar) hace en el servidor. Mismas reglas:
// · año completo = años con 12 meses; año corrido = enero hasta el último mes del año en curso
// · siete años por vista (como el visor de Power BI)
// · las empresas se cuentan por NIT, sin personas naturales (NIT 0) ni NIT en blanco
(function (raiz) {
  const PRODUCTO = ['clas', 'cuode', 'intensidad', 'mincit', 'cluster', 'capitulo', 'partida4', 'partida'];
  const TABLAS = [['departamento', 40], ['pais', 30], ['aduana', 25], ['clas', 5], ['grupo_pais', 10],
    ['cuode', 12], ['intensidad', 10], ['mincit', 12], ['cluster', 15], ['capitulo', 40],
    ['partida4', 100], ['partida', 30], ['empresa', 20]];
  const DIMS = ['departamento', 'pais', 'aduana', 'clas', 'grupo_pais', 'cuode', 'intensidad', 'mincit', 'cluster', 'capitulo', 'partida4', 'partida', 'empresa'];

  function columnas(buf, n) {
    // orden de exportar.py: dep u8, pais u16, aduana u8, producto u16, empresa u16, corrido u8, usdA, tonA, usdC, tonC (float32)
    let o = 0;
    const tomar = (Tipo, tam) => { const v = new Tipo(buf.slice(o, o + n * tam)); o += n * tam; return v; };
    return { dep: tomar(Uint8Array, 1), pais: tomar(Uint16Array, 2), adu: tomar(Uint8Array, 1),
      prod: tomar(Uint16Array, 2), emp: tomar(Uint16Array, 2), cor: tomar(Uint8Array, 1),
      usdA: tomar(Float32Array, 4), tonA: tomar(Float32Array, 4), usdC: tomar(Float32Array, 4), tonC: tomar(Float32Array, 4) };
  }

  class Visor {
    constructor(meta, buffers) {          // buffers: {año: ArrayBuffer ya descomprimido}
      this.meta = meta;
      this.T = meta.textos;
      this.prod = meta.productos;
      this.emp = meta.empresas;
      this.pg = meta.pais_grupo;
      this.sep = meta.sep_grupos;
      this.anios = meta.anios.map(Number);
      this.meses = {};
      for (const [a, m] of Object.entries(meta.meses_por_anio)) this.meses[+a] = m;
      this.filas = {};
      for (const a of this.anios) this.filas[a] = columnas(buffers[a], meta.archivos[a].filas);
      this.cache = new Map();
    }
    info() {
      const ult = this.anios[this.anios.length - 1];
      const ops = {};
      for (const d of this.meta.filtrables) ops[d] = this.valores(d);
      return { anios: this.anios, corte_corrido: Math.max(...this.meses[ult]),
        anios_completos: this.anios.filter(a => this.meses[a].length === 12), opciones: ops };
    }
    valores(d) {
      if (d !== 'grupo_pais') return [...this.T[d]].sort(cmp);
      return [...new Set(this.T[d].flatMap(t => t.split(this.sep)))].sort(cmp);
    }
    // valor (texto) de la dimensión d en la fila i del año a
    _dim(F, i, d) {
      switch (d) {
        case 'departamento': return F.dep[i];
        case 'pais': return F.pais[i];
        case 'aduana': return F.adu[i];
        case 'grupo_pais': return this.pg[F.pais[i]];
        case 'empresa': return this.emp[F.emp[i]][1];
        default: return this.prod[F.prod[i]][PRODUCTO.indexOf(d)];
      }
    }
    consultar(vista = 'corrido', anio = null, filtros = {}) {
      const k = JSON.stringify([vista, anio || '', Object.entries(filtros).sort()]);
      if (!this.cache.has(k)) { if (this.cache.size > 300) this.cache.clear(); this.cache.set(k, this._consultar(vista, anio, filtros)); }
      return this.cache.get(k);
    }
    _consultar(vista, anio, filtros) {
      const inf = this.info();
      const N = this.meta.anios_vista;
      let anios, corte;
      if (vista === 'completo') { anios = inf.anios_completos.slice(-N); corte = 12; }
      else { anios = this.anios.slice(-N); corte = inf.corte_corrido; }
      if (!anios.length) return { vacio: true, mensaje: 'Todavía no hay años completos.' };
      anio = anio && anios.includes(+anio) ? +anio : anios[anios.length - 1];
      const prev = anio - 1;
      const usdK = vista === 'completo' ? 'usdA' : 'usdC', tonK = vista === 'completo' ? 'tonA' : 'tonC';

      // filtros -> conjuntos de índices permitidos por dimensión
      const cond = [];
      for (const [d, val] of Object.entries(filtros)) {
        if (!DIMS.includes(d) || val == null || val === '' || val === 'Todos') continue;
        const ok = new Set();
        this.T[d].forEach((t, i) => { if (d === 'grupo_pais' ? t.split(this.sep).includes(val) : t === val) ok.add(i); });
        cond.push([d, ok]);
      }
      const serie = {};
      for (const a of new Set([...anios, prev])) serie[a] = [0, 0];
      const agg = DIMS.map(() => new Map());
      const nitY = new Set(), nitP = new Set(), cuentas = new Map();
      const sumar = (m, key, u, up, t) => { const g = m.get(key); if (g) { g[0] += u; g[1] += up; g[2] += t; } else m.set(key, [u, up, t]); };

      for (const a of Object.keys(serie).map(Number)) {
        const F = this.filas[a];
        if (!F) continue;
        const n = F.dep.length, U = F[usdK], TT = F[tonK], esY = a === anio, esP = a === prev, esCompleto = vista === 'completo';
        for (let i = 0; i < n; i++) {
          if (!esCompleto && !F.cor[i]) continue;   // meses después del corte del año corrido
          const u = U[i];
          let pasa = true;
          for (const [d, ok] of cond) if (!ok.has(this._dim(F, i, d))) { pasa = false; break; }
          if (!pasa) continue;
          const t = TT[i];
          serie[a][0] += u; serie[a][1] += t;
          if (!esY && !esP) continue;
          const pr = this.prod[F.prod[i]], em = this.emp[F.emp[i]];
          const vals = [F.dep[i], F.pais[i], F.adu[i], pr[0], this.pg[F.pais[i]], pr[1], pr[2], pr[3], pr[4], pr[5], pr[6], pr[7], em[1]];
          for (let p = 0; p < DIMS.length; p++) esY ? sumar(agg[p], vals[p], u, 0, t) : sumar(agg[p], vals[p], 0, u, 0);
          if (em[0] >= 0) (esY ? nitY : nitP).add(em[0]);
          let c = cuentas.get(F.dep[i]);
          if (!c) { c = { y: [new Set(), new Set(), new Set()], p: [new Set(), new Set(), new Set()] }; cuentas.set(F.dep[i], c); }
          const cc = esY ? c.y : c.p;
          if (em[0] >= 0) cc[0].add(em[0]);
          cc[1].add(F.pais[i]); cc[2].add(pr[6]);
        }
      }
      const hayPrev = this.meses[prev] !== undefined;
      const top = (d, n) => {
        const p = DIMS.indexOf(d);
        let filas;
        if (d === 'grupo_pais') {
          const por = new Map();
          for (const [i, v] of agg[p]) for (const g of this.T[d][i].split(this.sep)) {
            const a = por.get(g) || [0, 0, 0]; a[0] += v[0]; a[1] += v[1]; a[2] += v[2]; por.set(g, a);
          }
          filas = [...por].sort((x, y) => y[1][0] - x[1][0]).filter(([, v]) => v[0] || v[1]).map(([g, v]) => [g, v[0] / 1000, v[1] / 1000, v[2]]);
        } else {
          filas = [...agg[p]].sort((x, y) => y[1][0] - x[1][0]).filter(([, v]) => v[0] || v[1]).map(([i, v]) => [this.T[d][i], v[0] / 1000, v[1] / 1000, v[2]]);
        }
        return { filas: filas.slice(0, n), total: filas.length };
      };
      const out = { vista, anio, anterior: prev, corte, anios, filtros,
        serie: anios.map(a => [a, serie[a][0] / 1000, serie[a][1] / 1000]),
        kpi: { usd: serie[anio][0] / 1000, usd_ant: hayPrev ? serie[prev][0] / 1000 : null,
          ton: serie[anio][1], ton_ant: hayPrev ? serie[prev][1] : null,
          empresas: nitY.size, empresas_ant: hayPrev ? nitP.size : null },
        tablas: {}, info: inf, listo: true };
      for (const [d, n] of TABLAS) out.tablas[d] = top(d, n);
      out.indicadores = [...cuentas].map(([i, c]) => [this.T.departamento[i], c.y[0].size, c.p[0].size, c.y[1].size, c.p[1].size, c.y[2].size, c.p[2].size])
        .sort((x, y) => y[1] - x[1]);
      return out;
    }
  }
  // mismo orden que sorted() de Python (por código de carácter)
  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  async function descomprimir(resp) {
    const ds = new DecompressionStream('gzip');
    return await new Response(resp.body.pipeThrough(ds)).arrayBuffer();
  }
  async function cargarVisor(base, avance = () => {}) {
    const meta = JSON.parse(new TextDecoder().decode(await descomprimir(await fetch(base + 'datos/meta.json.gz'))));
    const anios = meta.anios.map(Number), buffers = {};
    let hechos = 0;
    await Promise.all(anios.map(async a => {
      buffers[a] = await descomprimir(await fetch(base + 'datos/' + meta.archivos[a].archivo));
      avance(++hechos, anios.length);
    }));
    return new Visor(meta, buffers);
  }
  const api = { Visor, cargarVisor, columnas };
  if (typeof module !== 'undefined') module.exports = api; else raiz.MotorVisor = api;
})(typeof window !== 'undefined' ? window : globalThis);
