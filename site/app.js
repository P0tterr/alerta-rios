// Painel: busca dados na API, calcula as análises e desenha a tela.
const $ = (id) => document.getElementById(id);
const NOMES = { normal: "Normal", atencao: "Atenção", alerta: "Alerta", emergencia: "Emergência", sem_dados: "Sem dados" };
const ORDEM = ["normal", "atencao", "alerta", "emergencia"];
const COTAS = ["atencao", "alerta", "emergencia"];
const css = (nome) => getComputedStyle(document.documentElement).getPropertyValue("--" + nome).trim();
const corFaixa = (f) => css(ORDEM.includes(f) ? f : "semdados");
const NS = "http://www.w3.org/2000/svg";
const svgEl = (tag, at = {}) => { const e = document.createElementNS(NS, tag); for (const k in at) e.setAttribute(k, at[k]); return e; };

const estado = { sensores: [], sensorId: null, horas: 24, leituras: [], alertas: [], an: null, grafico: null, ultimoStatus: {}, verTodosAlertas: false };
const ALERTAS_VISIVEIS = 5;

const num = (v, casas = 1) => v.toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
const fmtData = (d) => new Date(d).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", " às");
const fmtDuracao = (ms) => {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${String(m).padStart(2, "0")}` : `${h} h`;
};
const haQuanto = (ms) => {
  const min = Math.round(ms / 60000);
  if (min < 1) return "agora mesmo";
  if (min < 60) return `há ${min} min`;
  if (min < 1440) return `há ${Math.floor(min / 60)} h`;
  const d = Math.floor(min / 1440);
  return `há ${d} ${d === 1 ? "dia" : "dias"}`;
};
const nomePeriodo = (h) => (h <= 24 ? "últimas 24 h" : `últimos ${h / 24} dias`);
const faixaDe = (v, L) => (v >= L.emergencia ? "emergencia" : v >= L.alerta ? "alerta" : v >= L.atencao ? "atencao" : "normal");
const sensorAtual = () => estado.sensores.find((s) => s.sensor_id === estado.sensorId);
// Topo da escala = altura máxima do rio (config.js). Só passa disso se o nível medido passar.
const ALTURA_MAX = window.CONFIG.ALTURA_MAXIMA_CM || 292;
const topoEscala = (L, nivel) => Math.max(ALTURA_MAX, L.emergencia, Math.ceil((nivel || 0) * 1.05));

// ---------- Análises ----------
function analisar(leituras, lim) {
  if (!leituras.length) return null;
  const pts = leituras.map((l) => ({ t: Date.parse(l.timestamp), v: l.nivel_cm }));
  let min = pts[0], max = pts[0], soma = 0, msAcimaAlerta = 0;
  pts.forEach((p, i) => {
    if (p.v < min.v) min = p;
    if (p.v > max.v) max = p;
    soma += p.v;
    if (i > 0 && pts[i - 1].v >= lim.alerta) msAcimaAlerta += p.t - pts[i - 1].t;
  });
  // Tendência (cm/h): regressão linear sobre a última hora
  const ultimo = pts[pts.length - 1];
  const janela = pts.filter((p) => p.t >= ultimo.t - 3600e3);
  let taxa = null;
  if (janela.length >= 2) {
    const n = janela.length;
    const mx = janela.reduce((a, p) => a + p.t, 0) / n;
    const my = janela.reduce((a, p) => a + p.v, 0) / n;
    const nume = janela.reduce((a, p) => a + (p.t - mx) * (p.v - my), 0);
    const den = janela.reduce((a, p) => a + (p.t - mx) ** 2, 0);
    if (den > 0) taxa = (nume / den) * 3600e3;
  }
  return { pts, min, max, media: soma / pts.length, taxa, msAcimaAlerta };
}

// ---------- Previsão ----------
// Modelo simples e explicável:
//  1. Ajusta uma reta (regressão linear) nas leituras das últimas JANELA_H horas -> velocidade (cm/h).
//  2. Projeta para frente com "tendência amortecida": a velocidade perde força com o tempo
//     (constante TAU_H), porque rio não sobe nem desce em linha reta para sempre.
//  3. Faixa de incerteza (95%) = ruído das leituras + incerteza da velocidade + 2 cm por hora de antecedência.
const PREV = { HORIZONTE_H: 6, JANELA_H: 3, TAU_H: 6, PASSO_MIN: 15 };
function prever(leituras) {
  if (leituras.length < 4) return null;
  const tFim = Date.parse(leituras[leituras.length - 1].timestamp);
  const pts = leituras
    .map((l) => ({ h: (Date.parse(l.timestamp) - tFim) / 3600e3, v: l.nivel_cm }))
    .filter((p) => p.h >= -PREV.JANELA_H);
  if (pts.length < 4 || -pts[0].h < 0.5) return null; // precisa de pelo menos 30 min de dados
  const n = pts.length;
  const mh = pts.reduce((a, p) => a + p.h, 0) / n, mv = pts.reduce((a, p) => a + p.v, 0) / n;
  const sxx = pts.reduce((a, p) => a + (p.h - mh) ** 2, 0);
  const vel = pts.reduce((a, p) => a + (p.h - mh) * (p.v - mv), 0) / sxx; // cm/h
  const base = mv + vel * (0 - mh); // nível "agora" segundo a reta (menos ruído que a última leitura)
  const residuos = pts.map((p) => p.v - (mv + vel * (p.h - mh)));
  const ruido = Math.sqrt(residuos.reduce((a, r) => a + r * r, 0) / Math.max(1, n - 2));
  const erroVel = ruido / Math.sqrt(sxx);
  const serie = [];
  for (let m = 0; m <= PREV.HORIZONTE_H * 60; m += PREV.PASSO_MIN) {
    const h = m / 60;
    const desloc = PREV.TAU_H * (1 - Math.exp(-h / PREV.TAU_H)); // "horas efetivas" de tendência
    const v = Math.max(0, base + vel * desloc);
    const erro = 1.96 * Math.sqrt(ruido ** 2 + (erroVel * desloc) ** 2) + 2 * h;
    serie.push({ t: tFim + h * 3600e3, h, v, min: Math.max(0, v - erro), max: v + erro });
  }
  return { tFim, vel, ruido, serie };
}
// Quando a previsão central cruza uma cota (para cima ou para baixo)
function cruzamento(prev, valor) {
  const s = prev.serie;
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1], b = s[i];
    if ((a.v < valor) !== (b.v < valor)) {
      const f = (valor - a.v) / (b.v - a.v);
      return { t: a.t + f * (b.t - a.t), subindo: b.v > a.v };
    }
  }
  return null;
}
const fmtHora = (t) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const fmtDaqui = (ms) => {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 60) return `${Math.max(5, Math.round(min / 5) * 5)} min`;
  const h = Math.floor(min / 60), m = Math.round((min % 60) / 15) * 15;
  return m && h < 3 ? `${h} h ${m}` : `${Math.round(min / 60)} h`;
};

// Frase curta que responde "preciso me preocupar?"
function ritmo(taxa) {
  if (taxa == null) return "";
  if (Math.abs(taxa) < 2) return "Estável na última hora";
  const v = `${num(Math.abs(taxa))} cm por hora`;
  if (taxa > 0) return taxa > 15 ? `Subindo rápido, ${v}` : `Subindo ${v}`;
  return taxa < -15 ? `Baixando rápido, ${v}` : `Baixando ${v}`;
}
const naFaixa = (f) => (f === "normal" ? "normal" : `em ${NOMES[f].toLowerCase()}`);
function resumo(L, nivel, prev) {
  // descendo e acima de alguma cota: o que importa é quanto falta para sair dela
  const abaixo = [...COTAS].reverse().find((f) => nivel >= L[f]);
  if (prev && prev.vel <= -2 && abaixo) {
    let txt = `Está ${num(nivel - L[abaixo], 0)} cm acima da cota de ${NOMES[abaixo].toLowerCase()} (${num(L[abaixo], 0)} cm).`;
    const c = cruzamento(prev, L[abaixo]);
    if (c && !c.subindo) txt += ` Pela previsão, fica abaixo dela por volta das ${fmtHora(c.t)}.`;
    return txt;
  }
  const proxima = COTAS.find((f) => nivel < L[f]);
  if (!proxima) return `Está ${num(nivel - L.emergencia, 0)} cm acima da cota de emergência (${num(L.emergencia, 0)} cm).`;
  const falta = L[proxima] - nivel;
  let txt = `Faltam ${num(falta, 0)} cm para a cota de ${NOMES[proxima].toLowerCase()} (${num(L[proxima], 0)} cm).`;
  const c = prev && cruzamento(prev, L[proxima]);
  if (c && c.subindo) txt += ` Pela previsão, chega lá por volta das ${fmtHora(c.t)}.`;
  return txt;
}

// ---------- Corte do rio (SVG do topo) ----------
function desenharRio(sensor, nivel) {
  let svg = $("rio");
  const L = sensor.limiares;
  const topo = topoEscala(L, nivel);
  const BASE = 300, ALTO = 78;
  const y = (v) => BASE - (Math.max(0, Math.min(v, topo)) / topo) * (BASE - ALTO);
  const canal = `M60,${ALTO} C112,${ALTO} 128,${BASE} 200,${BASE} L440,${BASE} C512,${BASE} 528,${ALTO} 580,${ALTO}`;
  svg.replaceChildren();

  const defs = svgEl("defs");
  defs.innerHTML = `
    <linearGradient id="g-agua" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3cc0ec" stop-opacity=".95"/><stop offset="1" stop-color="#06486b"/></linearGradient>
    <linearGradient id="g-terra" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1d3b33"/><stop offset="1" stop-color="#0b1c1a"/></linearGradient>
    <linearGradient id="g-ponte" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3a5466"/><stop offset="1" stop-color="#22394a"/></linearGradient>
    <clipPath id="c-canal"><path d="${canal} Z"/></clipPath>
    <linearGradient id="g-fade-x" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".07" stop-color="#fff"/><stop offset=".93" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <linearGradient id="g-fade-y" x1="0" y1="0" x2="0" y2="1"><stop offset=".8" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <mask id="m-fade-y" maskUnits="userSpaceOnUse" x="0" y="0" width="640" height="340"><rect width="640" height="340" fill="url(#g-fade-y)"/></mask>
    <mask id="m-fade" maskUnits="userSpaceOnUse" x="0" y="0" width="640" height="340"><rect width="640" height="340" fill="url(#g-fade-x)" mask="url(#m-fade-y)"/></mask>`;
  svg.append(defs);
  const cena = svgEl("g", { mask: "url(#m-fade)" });
  svg.append(cena);
  svg = cena;

  // água + ondas, recortadas no formato do canal
  const g = svgEl("g", { "clip-path": "url(#c-canal)" });
  if (nivel != null) {
    const yn = y(nivel);
    const onda = (amp, dy, cls, cor) => {
      // ondas de comprimento 160 (a animação desloca exatamente 160 px, então emenda sem pulo)
      let d = `M-160,${yn + dy}`;
      for (let x = -160; x < 800; x += 160) d += ` q40,${-amp} 80,0 t80,0`;
      d += ` L800,${BASE + 10} L-160,${BASE + 10} Z`;
      return svgEl("path", { d, class: cls, fill: cor });
    };
    g.append(onda(5, 2, "rio-onda lenta", "#5fd0f5"));
    g.append(onda(4, 4, "rio-onda", "url(#g-agua)"));
    // reflexo suave
    g.append(svgEl("rect", { x: 180, y: yn + 22, width: 70, height: 3, rx: 1.5, fill: "#fff", opacity: .14 }));
    g.append(svgEl("rect", { x: 380, y: yn + 40, width: 46, height: 3, rx: 1.5, fill: "#fff", opacity: .1 }));
  }
  svg.append(g);

  // margens (terra)
  svg.append(svgEl("path", { d: `M0,${ALTO} L60,${ALTO} C112,${ALTO} 128,${BASE} 200,${BASE} L440,${BASE} C512,${BASE} 528,${ALTO} 580,${ALTO} L640,${ALTO} L640,340 L0,340 Z`, fill: "url(#g-terra)" }));
  svg.append(svgEl("path", { d: `M0,${ALTO} L60,${ALTO} C112,${ALTO} 128,${BASE} 200,${BASE} L440,${BASE} C512,${BASE} 528,${ALTO} 580,${ALTO} L640,${ALTO}`, fill: "none", stroke: "#2f6b4f", "stroke-width": 3 }));

  // linhas de cota
  // no celular o desenho encolhe: aumenta a letra das etiquetas para continuar legível
  const escala = (svg.ownerSVGElement || svg).getBoundingClientRect().width / 640 || 1;
  const fs = Math.min(14, Math.max(11.5, 9.5 / escala));
  for (const f of ["atencao", "alerta", "emergencia"]) {
    const yl = y(L[f]);
    svg.append(svgEl("line", { x1: 24, x2: 616, y1: yl, y2: yl, stroke: css(f + "-viva"), "stroke-width": 1.4, "stroke-dasharray": "5 5", opacity: .9 }));
    const rotulo = `${NOMES[f]} · ${num(L[f], 0)}`;
    const largura = rotulo.length * fs * 0.61 + 16, alto = fs + 8;
    svg.append(svgEl("rect", { x: 616 - largura, y: yl - alto / 2, width: largura, height: alto, rx: alto / 2, fill: css(f + "-viva") }));
    const t = svgEl("text", { x: 616 - largura / 2, y: yl + fs * 0.36, "text-anchor": "middle", "font-size": fs, "font-weight": 700, fill: "#10202c", "font-family": "Manrope, sans-serif" });
    t.textContent = rotulo;
    svg.append(t);
  }

  // ponte + sensor
  svg.append(svgEl("rect", { x: 0, y: 44, width: 640, height: 12, fill: "url(#g-ponte)" }));
  svg.append(svgEl("rect", { x: 0, y: 40, width: 640, height: 4, fill: "#4c6a7e" }));
  for (let x = 8; x < 640; x += 26) svg.append(svgEl("rect", { x, y: 24, width: 3, height: 16, fill: "#3a5466" }));
  svg.append(svgEl("rect", { x: 0, y: 22, width: 640, height: 3, fill: "#4c6a7e" }));
  svg.append(svgEl("rect", { x: 0, y: 56, width: 34, height: ALTO - 56, fill: "#22394a" }));
  svg.append(svgEl("rect", { x: 606, y: 56, width: 34, height: ALTO - 56, fill: "#22394a" }));
  svg.append(svgEl("rect", { x: 304, y: 56, width: 32, height: 16, rx: 3, fill: "#dfe9f0" }));
  svg.append(svgEl("circle", { cx: 313, cy: 64, r: 4, fill: "#24384a" }));
  svg.append(svgEl("circle", { cx: 327, cy: 64, r: 4, fill: "#24384a" }));
  if (nivel != null) {
    svg.append(svgEl("line", { x1: 320, x2: 320, y1: 74, y2: y(nivel) - 6, stroke: "#8fe1ff", "stroke-width": 2, "stroke-dasharray": "3 4", class: "rio-feixe", opacity: .9 }));
    svg.append(svgEl("circle", { cx: 320, cy: y(nivel), r: 4.5, fill: "#fff" }));
    svg.append(svgEl("circle", { cx: 320, cy: y(nivel), r: 9, fill: "none", stroke: "#fff", "stroke-opacity": .4 }));
  }
}

// ---------- Topo: leitura atual ----------
function desenharTopo(sensor, an) {
  const ult = sensor.ultima_leitura;
  $("nome-estacao").textContent = sensor.nome;
  $("nivel-atual").textContent = ult ? num(ult.nivel_cm) : "—";
  $("situacao").textContent = NOMES[sensor.status] || sensor.status;
  $("pilula").style.setProperty("--cor", css((ORDEM.includes(sensor.status) ? sensor.status : "semdados") + "-viva"));

  const vivo = $("aovivo");
  if (ult) {
    const idade = Date.now() - Date.parse(ult.timestamp);
    const atrasado = idade > window.CONFIG.SEM_SINAL_APOS_MIN * 60e3;
    $("ritmo").textContent = atrasado ? "" : ritmo(an?.taxa);
    $("resumo").textContent = resumo(sensor.limiares, ult.nivel_cm, atrasado ? null : estado.prev);
    $("quando").textContent = atrasado
      ? `A estação não envia dados ${haQuanto(idade)}. Última leitura em ${fmtData(ult.timestamp)}.`
      : `Última leitura ${haQuanto(idade)} (${fmtData(ult.timestamp)})`;
    $("quando").classList.toggle("atrasado", atrasado);
    vivo.classList.toggle("parado", atrasado);
    vivo.lastElementChild.textContent = atrasado ? "sem sinal" : "ao vivo";
    document.title = `${num(ult.nivel_cm, 0)} cm · ${NOMES[sensor.status] || ""} · ${sensor.nome} · Alerta Rios`;
  } else {
    $("ritmo").textContent = "";
    $("resumo").textContent = "A estação ainda não enviou nenhuma leitura.";
    $("quando").textContent = "Assim que o ESP32 mandar a primeira medida, ela aparece aqui.";
    vivo.classList.add("parado");
  }
  desenharRio(sensor, ult?.nivel_cm);
}

// ---------- Quadro de previsão ----------
function desenharPrevisao(sensor) {
  const prev = estado.prev, L = sensor.limiares;
  const grade = $("prev-grade"), frase = $("prev-frase");
  const ult = sensor.ultima_leitura;
  const atrasado = ult && Date.now() - Date.parse(ult.timestamp) > window.CONFIG.SEM_SINAL_APOS_MIN * 60e3;
  if (!prev || atrasado) {
    frase.textContent = atrasado
      ? "Sem previsão: a estação está sem enviar leituras."
      : "Ainda não há leituras suficientes. A previsão precisa de pelo menos 30 min de dados.";
    grade.replaceChildren();
    return;
  }
  // frase principal: vai mudar de faixa?
  const agoraF = faixaDe(prev.serie[0].v, L);
  const fimF = faixaDe(prev.serie[prev.serie.length - 1].v, L);
  let txt;
  const cotasCruzadas = COTAS.map((f) => ({ f, c: cruzamento(prev, L[f]) })).filter((x) => x.c);
  if (cotasCruzadas.length) {
    const { f, c } = cotasCruzadas.sort((a, b) => a.c.t - b.c.t)[0];
    txt = c.subindo
      ? `Deve passar da cota de ${NOMES[f].toLowerCase()} (${num(L[f], 0)} cm) por volta das ${fmtHora(c.t)}, daqui a cerca de ${fmtDaqui(c.t - Date.now())}.`
      : `Deve voltar para baixo da cota de ${NOMES[f].toLowerCase()} (${num(L[f], 0)} cm) por volta das ${fmtHora(c.t)}.`;
  } else if (agoraF === fimF) {
    const vFim = prev.serie[prev.serie.length - 1].v, dif = vFim - prev.serie[0].v;
    txt = `Deve continuar ${naFaixa(agoraF)} nas próximas ${PREV.HORIZONTE_H} h` +
      (Math.abs(dif) < 5 ? ", sem grandes mudanças." : `, ${dif > 0 ? "subindo" : "baixando"} para cerca de ${num(vFim, 0)} cm.`);
  } else txt = "";
  // aviso se a faixa provável já encosta na próxima cota, mesmo sem a linha central cruzar
  const proxima = COTAS.find((f) => prev.serie[0].v < L[f]);
  if (!cotasCruzadas.some((x) => x.c.subindo) && proxima && prev.serie.some((p) => p.max >= L[proxima]))
    txt += ` Há chance de chegar à cota de ${NOMES[proxima].toLowerCase()} se a subida acelerar.`;
  frase.textContent = txt;

  grade.replaceChildren(...[1, 3, 6].map((h) => {
    const p = prev.serie.find((x) => x.h >= h) || prev.serie[prev.serie.length - 1];
    const f = faixaDe(p.v, L);
    const d = document.createElement("div");
    d.className = "prev-item";
    d.style.setProperty("--cor", corFaixa(f));
    d.innerHTML = `<dt></dt><dd class="prev-valor"></dd><dd class="prev-faixa"></dd><dd class="prev-nota"></dd>`;
    d.querySelector("dt").textContent = `Em ${h} h (${fmtHora(p.t)})`;
    d.querySelector(".prev-valor").innerHTML = `${num(p.v, 0)}<small>cm</small>`;
    d.querySelector(".prev-faixa").innerHTML = `<i></i>${NOMES[f]}`;
    d.querySelector(".prev-nota").textContent = `provável entre ${num(p.min, 0)} e ${num(p.max, 0)} cm`;
    return d;
  }));
}

// ---------- Números do período ----------
function desenharStats(an) {
  $("titulo-periodo").textContent = `Resumo ${estado.horas <= 24 ? "das" : "dos"} ${nomePeriodo(estado.horas)}`;
  const val = (id, v) => ($(id).innerHTML = v == null ? "—" : `${num(v)}<small>cm</small>`);
  if (!an) {
    ["min", "max", "media", "tempo-alerta"].forEach((id) => ($(id).textContent = "—"));
    ["min-quando", "max-quando", "n-leituras", "tempo-alerta-nota"].forEach((id) => ($(id).innerHTML = "&nbsp;"));
    return;
  }
  val("min", an.min.v); $("min-quando").textContent = fmtData(an.min.t);
  val("max", an.max.v); $("max-quando").textContent = fmtData(an.max.t);
  val("media", an.media); $("n-leituras").textContent = `${an.pts.length.toLocaleString("pt-BR")} leituras`;
  $("tempo-alerta").textContent = an.msAcimaAlerta > 0 ? fmtDuracao(an.msAcimaAlerta) : "Nenhum";
  $("tempo-alerta-nota").textContent = an.msAcimaAlerta > 0 ? "com o rio em alerta ou pior" : "o rio não chegou ao alerta";
}

// ---------- Gráfico ----------
const faixasPlugin = {
  id: "faixas",
  beforeDatasetsDraw(chart, _a, opts) {
    const { ctx, chartArea: a, scales: { y } } = chart;
    const L = opts.limiares;
    if (!L) return;
    ctx.save();
    for (const [f, de, ate] of [["atencao", L.atencao, L.alerta], ["alerta", L.alerta, L.emergencia], ["emergencia", L.emergencia, Infinity]]) {
      const y1 = Math.max(a.top, y.getPixelForValue(Math.min(ate, y.max)));
      const y2 = Math.min(a.bottom, y.getPixelForValue(de));
      if (y2 <= y1) continue;
      ctx.fillStyle = css(f); ctx.globalAlpha = 0.06; ctx.fillRect(a.left, y1, a.right - a.left, y2 - y1);
      if (y2 >= a.bottom) continue;
      ctx.globalAlpha = 1; ctx.strokeStyle = css(f); ctx.setLineDash([5, 4]); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(a.left, y2); ctx.lineTo(a.right, y2); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  },
  afterDatasetsDraw(chart, _a, opts) {
    const { ctx, chartArea: a, scales: { y } } = chart;
    const L = opts.limiares;
    // etiquetas por cima da linha: bolinha colorida + texto na cor do texto (a cor sozinha não carrega o significado)
    if (L) {
      ctx.save();
      for (const f of COTAS) {
        const y2 = y.getPixelForValue(L[f]);
        if (y2 <= a.top || y2 >= a.bottom) continue;
        const rot = `${NOMES[f]} · ${num(L[f], 0)} cm`;
        ctx.font = `700 11px ${css("fonte")}`; ctx.textAlign = "right"; ctx.textBaseline = "middle";
        const w = ctx.measureText(rot).width;
        ctx.fillStyle = css("card"); ctx.globalAlpha = 0.92;
        ctx.beginPath(); ctx.roundRect(a.right - w - 26, y2 - 19, w + 24, 16, 8); ctx.fill(); ctx.globalAlpha = 1;
        ctx.fillStyle = css(f); ctx.beginPath(); ctx.arc(a.right - w - 15, y2 - 11, 3.5, 0, 7); ctx.fill();
        ctx.fillStyle = css("texto-2"); ctx.fillText(rot, a.right - 6, y2 - 11);
      }
      ctx.restore();
    }
    // linha "agora": separa o que foi medido da previsão
    const xa = chart.scales.x.getPixelForValue(Date.now());
    if (estado.prev && xa > a.left && xa < a.right) {
      ctx.save();
      ctx.strokeStyle = css("texto-3"); ctx.lineWidth = 1; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(xa, a.top); ctx.lineTo(xa, a.bottom); ctx.stroke(); ctx.setLineDash([]);
      ctx.font = `700 11px ${css("fonte")}`; ctx.fillStyle = css("texto-2"); ctx.textBaseline = "top";
      ctx.textAlign = "right"; ctx.fillText("medido", xa - 6, a.top + 4);
      ctx.textAlign = "left"; ctx.fillText("previsão", xa + 6, a.top + 4);
      ctx.restore();
    }
    const ativo = chart.tooltip?.getActiveElements?.()[0];
    if (!ativo) return;
    // linha vertical que acompanha o mouse
    ctx.save();
    ctx.strokeStyle = css("texto-3"); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(ativo.element.x, a.top); ctx.lineTo(ativo.element.x, a.bottom); ctx.stroke();
    ctx.restore();
  },
};

function desenharGrafico(sensor, an) {
  const dados = estado.leituras.map((l) => ({ x: Date.parse(l.timestamp), y: l.nivel_cm }));
  const agora = Date.now(), ini = agora - estado.horas * 3600e3;
  const fim = estado.prev ? Math.max(agora, estado.prev.serie[estado.prev.serie.length - 1].t) : agora;
  const L = sensor.limiares;
  const fonte = { family: css("fonte"), size: 11, weight: 600 };
  const formatoX = (v) => {
    const d = new Date(v);
    return estado.horas <= 24 ? d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }).replace(".", "");
  };
  // Eixo começa perto dos dados (não no zero) para a variação aparecer, mas sempre mostra a cota de atenção.
  const yMinBase = Math.max(0, Math.floor((Math.min(an ? an.min.v : L.atencao, L.atencao) - 40) / 50) * 50);
  const prevMax = estado.prev ? Math.max(...estado.prev.serie.map((p) => p.max)) : 0;
  const prevMin = estado.prev ? Math.min(...estado.prev.serie.map((p) => p.min)) : Infinity;
  // Topo do gráfico = altura máxima do rio; só aumenta se os dados passarem dela.
  const acima = Math.max(L.emergencia, (an?.max.v || 0) + 10, prevMax + 5);
  const yMax = acima <= ALTURA_MAX ? ALTURA_MAX : Math.ceil(acima / 50) * 50;
  $("sub-grafico").textContent = an
    ? `${nomePeriodo(estado.horas)[0].toUpperCase() + nomePeriodo(estado.horas).slice(1)} · o rio variou ${num(an.max.v - an.min.v, 0)} cm`
    : "Sem leituras no período";
  const datasets = [{
    tipo: "medido", data: dados, borderColor: css("agua"), borderWidth: 2, fill: false,
    pointRadius: 0, pointHoverRadius: 5, pointHoverBackgroundColor: css("card"), pointHoverBorderColor: css("agua"), pointHoverBorderWidth: 2.5,
    tension: 0.3, cubicInterpolationMode: "monotone",
  }];
  const prev = estado.prev;
  if (prev) {
    const s = prev.serie;
    datasets.push(
      { tipo: "faixa", data: s.map((p) => ({ x: p.t, y: p.max })), borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, fill: "+1", backgroundColor: css("agua") + "26" },
      { tipo: "faixa", data: s.map((p) => ({ x: p.t, y: p.min })), borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, fill: false },
      { tipo: "previsao", data: s.map((p) => ({ x: p.t, y: p.v, min: p.min, max: p.max })), borderColor: css("agua"), borderWidth: 2, borderDash: [6, 5], fill: false,
        pointRadius: 0, pointHoverRadius: 5, pointHoverBackgroundColor: css("card"), pointHoverBorderColor: css("agua"), pointHoverBorderWidth: 2.5 },
    );
  }
  const opcoes = {
    responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
    interaction: { mode: "nearest", axis: "x", intersect: false },
    layout: { padding: { top: 6, right: 4 } },
    plugins: {
      legend: { display: false },
      faixas: { limiares: L },
      tooltip: {
        backgroundColor: css("texto"), titleColor: css("card"), bodyColor: css("card"),
        titleFont: { ...fonte, weight: 500 }, bodyFont: { family: css("fonte"), size: 14, weight: 700 },
        cornerRadius: 8, displayColors: false, padding: 10, caretSize: 0,
        filter: (it) => it.dataset.tipo !== "faixa",
        callbacks: {
          title: (it) => (it[0]?.dataset.tipo === "previsao" ? "Previsão para " : "") + fmtData(it[0].parsed.x),
          label: (it) => {
            const r = it.raw;
            const base = `${num(it.parsed.y)} cm · ${NOMES[faixaDe(it.parsed.y, L)]}`;
            return it.dataset.tipo === "previsao" ? [base, `provável: ${num(r.min, 0)} a ${num(r.max, 0)} cm`] : base;
          },
        },
      },
    },
    scales: {
      x: { type: "linear", min: ini, max: fim, ticks: { color: css("texto-3"), font: fonte, callback: formatoX, maxTicksLimit: 7, maxRotation: 0 }, grid: { display: false }, border: { color: css("eixo") } },
      y: { min: Math.max(0, Math.min(yMinBase, Math.floor((prevMin - 10) / 50) * 50)), max: yMax, ticks: { color: css("texto-3"), font: fonte, padding: 8, stepSize: 50, callback: (v) => `${v} cm` },
           grid: { color: css("borda"), drawTicks: false }, border: { display: false } },
    },
  };
  if (estado.grafico) {
    estado.grafico.data.datasets = datasets;
    estado.grafico.options = opcoes;
    estado.grafico.update();
  } else {
    estado.grafico = new Chart($("grafico"), { type: "line", data: { datasets }, options: opcoes, plugins: [faixasPlugin] });
  }
  desenharTabela(L);
}

// Tabela acessível: todas as leituras (a cada 10 min), da mais nova para a mais antiga (máx. 300 linhas)
function desenharTabela(L) {
  const linhas = [];
  for (let i = estado.leituras.length - 1; i >= 0 && linhas.length < 300; i--) {
    const l = estado.leituras[i];
    const tr = document.createElement("tr");
    const f = faixaDe(l.nivel_cm, L);
    tr.innerHTML = `<td>${fmtData(l.timestamp)}</td><td>${num(l.nivel_cm)} cm</td><td><i style="--cor:${corFaixa(f)}"></i>${NOMES[f]}</td>`;
    linhas.push(tr);
  }
  $("tabela-corpo").replaceChildren(...linhas);
}

// ---------- Alertas (linha do tempo) ----------
function desenharEventos(alertas) {
  const ol = $("eventos");
  const botao = $("mais-alertas");
  if (!alertas.length) {
    ol.innerHTML = '<li class="vazio">Nenhum alerta registrado. O rio não mudou de faixa.</li>';
    botao.hidden = true;
    return;
  }
  const lista = estado.verTodosAlertas ? alertas : alertas.slice(0, ALERTAS_VISIVEIS);
  botao.hidden = alertas.length <= ALERTAS_VISIVEIS;
  botao.textContent = estado.verTodosAlertas ? "Mostrar só os mais recentes" : `Mostrar mais ${alertas.length - ALERTAS_VISIVEIS} alertas`;
  ol.replaceChildren(...lista.map((a) => {
    const subiu = /subiu/i.test(a.mensagem);
    const li = document.createElement("li");
    li.style.setProperty("--cor", corFaixa(a.nivel));
    li.innerHTML = `
      <span class="ponto"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${subiu ? "M12 19V5M6 11l6-6 6 6" : "M12 5v14M6 13l6 6 6-6"}"/></svg></span>
      <div><strong></strong><div class="meta"></div></div>
      <div><div class="cota-ev"></div><div class="quando-ev"></div></div>`;
    li.querySelector("strong").textContent = `${subiu ? "Subiu para" : "Baixou para"} ${(NOMES[a.nivel] || a.nivel).toLowerCase()}`;
    li.querySelector(".meta").textContent = fmtData(a.timestamp);
    li.querySelector(".cota-ev").textContent = `${num(a.nivel_cm)} cm`;
    li.querySelector(".quando-ev").textContent = haQuanto(Date.now() - Date.parse(a.timestamp));
    return li;
  }));
}

// ---------- Faixas de risco ----------
function desenharCotas(sensor) {
  const L = sensor.limiares;
  const nivel = sensor.ultima_leitura?.nivel_cm;
  const topo = topoEscala(L, nivel);
  const pct = (v) => `${(Math.min(v, topo) / topo) * 100}%`;
  const barra = $("barra-cotas");
  barra.replaceChildren();
  const faixas = [["normal", 0, L.atencao], ["atencao", L.atencao, L.alerta], ["alerta", L.alerta, L.emergencia], ["emergencia", L.emergencia, topo]];
  for (const [f, de, ate] of faixas) {
    const s = document.createElement("div");
    s.className = "seg"; s.style.width = `${((ate - de) / topo) * 100}%`; s.style.background = corFaixa(f);
    barra.append(s);
  }
  for (const f of COTAS) {
    if (nivel != null && Math.abs(Math.min(nivel, topo) - L[f]) < topo * 0.05) continue; // não encosta no marcador
    const e = document.createElement("span");
    e.className = "escala"; e.style.left = pct(L[f]); e.textContent = num(L[f], 0);
    barra.append(e);
  }
  if (nivel != null) {
    const m = document.createElement("div");
    m.className = "marcador"; m.style.left = pct(nivel);
    m.innerHTML = `<span>Agora: ${num(nivel)} cm</span><i></i>`;
    barra.append(m);
  }
  const atual = faixaDe(nivel ?? -Infinity, L);
  $("cotas").replaceChildren(...["normal", ...COTAS].map((f) => {
    const li = document.createElement("li");
    li.style.setProperty("--cor", corFaixa(f));
    if (nivel != null && f === atual) li.className = "atual";
    let falta = "";
    if (f === "normal") falta = `abaixo de ${num(L.atencao, 0)} cm`;
    else if (nivel != null) falta = nivel >= L[f] ? "atingida" : `faltam ${num(L[f] - nivel, 0)} cm`;
    const faixa = f === "normal" ? "" : `${num(L[f], 0)} cm`;
    li.innerHTML = `<i></i><span>${NOMES[f]}${nivel != null && f === atual ? ' <small>agora</small>' : ""}</span><b>${faixa}</b><em>${falta}</em>`;
    return li;
  }));
}

// ---------- Aviso ----------
function desenharAviso() {
  const graves = estado.sensores.filter((s) => s.status === "alerta" || s.status === "emergencia");
  const av = $("aviso");
  av.hidden = !graves.length;
  av.replaceChildren(...graves.map((s) => {
    const d = document.createElement("div");
    d.style.setProperty("--cor", corFaixa(s.status));
    d.innerHTML = `<b></b><span></span>`;
    d.firstChild.textContent = `${NOMES[s.status]} em ${s.nome}`;
    d.lastChild.textContent = `O rio está com ${num(s.ultima_leitura.nivel_cm)} cm. Fique atento aos avisos da Defesa Civil.`;
    return d;
  }));
  for (const s of graves) {
    const antes = estado.ultimoStatus[s.sensor_id];
    if (antes && ORDEM.indexOf(s.status) > ORDEM.indexOf(antes) && "Notification" in window && Notification.permission === "granted") {
      new Notification("Alerta Rios", { body: `${NOMES[s.status]} em ${s.nome}: ${num(s.ultima_leitura.nivel_cm)} cm` });
    }
  }
  estado.sensores.forEach((s) => (estado.ultimoStatus[s.sensor_id] = s.status));
}

// ---------- Fluxo ----------
function redesenhar() {
  const sensor = sensorAtual();
  if (!sensor) return;
  desenharAviso();
  desenharTopo(sensor, estado.an);
  desenharPrevisao(sensor);
  desenharStats(estado.an);
  desenharGrafico(sensor, estado.an);
  desenharEventos(estado.alertas);
  desenharCotas(sensor);
}

// "Assinatura" das últimas leituras: se mudar, chegou dado novo
const assinatura = (sensores) => sensores.map((s) => `${s.sensor_id}:${s.ultima_leitura?.timestamp}:${s.ultima_leitura?.nivel_cm}:${s.status}`).join("|");
let atualizando = false;

async function atualizar() {
  if (atualizando) return;
  atualizando = true;
  try {
    estado.sensores = await API.sensores();
    estado.assinatura = assinatura(estado.sensores);
    if (!estado.sensores.length) {
      $("nome-estacao").textContent = "Nenhuma estação enviou dados ainda";
      $("resumo").textContent = "Assim que o ESP32 mandar a primeira leitura, ela aparece aqui.";
      $("atualizado").textContent = "Aguardando a primeira leitura do ESP32.";
      return;
    }
    if (!estado.sensorId || !sensorAtual()) estado.sensorId = estado.sensores[0].sensor_id;
    const sel = $("sensor");
    sel.replaceChildren(...estado.sensores.map((s) => new Option(s.nome, s.sensor_id)));
    sel.value = estado.sensorId;

    const sensor = sensorAtual();
    const ate = new Date(), desde = new Date(ate - estado.horas * 3600e3);
    const [leituras, alertas] = await Promise.all([API.leituras(sensor.sensor_id, desde, ate), API.alertas(sensor.sensor_id)]);
    estado.leituras = leituras;
    estado.alertas = alertas;
    estado.an = analisar(leituras, sensor.limiares);
    estado.prev = prever(leituras);
    redesenhar();
    $("atualizado").textContent = `Atualizado às ${new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })} · estação ${sensor.sensor_id}`;
  } catch (e) {
    console.error(e);
    const av = $("aviso");
    av.hidden = false;
    const d = document.createElement("div");
    d.style.setProperty("--cor", css("texto-3"));
    d.innerHTML = "<b>Sem comunicação com o servidor</b><span></span>";
    d.lastChild.textContent = `Os dados podem estar desatualizados. Tentando de novo em ${window.CONFIG.ATUALIZAR_A_CADA_SEG} s.`;
    av.replaceChildren(d);
  } finally {
    atualizando = false;
  }
}

// Verificação rápida: pergunta só a lista de estações (resposta pequena) e,
// se alguma estação recebeu leitura nova, redesenha a página na hora.
async function verificarNovidade() {
  if (atualizando || document.hidden) return;
  try {
    const sensores = await API.sensores();
    if (assinatura(sensores) !== estado.assinatura) atualizar();
  } catch (e) { /* o ciclo completo mostra o aviso de erro */ }
}

function baixarCsv() {
  const linhas = ["data_hora_utc;nivel_cm", ...estado.leituras.map((l) => `${l.timestamp};${String(l.nivel_cm).replace(".", ",")}`)];
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([linhas.join("\n")], { type: "text/csv" }));
  a.download = `${estado.sensorId}_${estado.horas}h.csv`;
  a.click();
}

// ---------- Tema claro/escuro ----------
function temaEscuro() {
  const t = document.documentElement.dataset.theme;
  return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
}
$("tema").addEventListener("click", () => {
  const escuro = !temaEscuro();
  document.documentElement.dataset.theme = escuro ? "dark" : "light";
  try { localStorage.setItem("tema", escuro ? "escuro" : "claro"); } catch (e) {}
  redesenhar();
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", redesenhar);

document.querySelectorAll(".segmentos button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll(".segmentos button").forEach((x) => x.setAttribute("aria-pressed", x === b));
    estado.horas = Number(b.dataset.horas);
    atualizar();
  })
);
$("sensor").addEventListener("change", (e) => { estado.sensorId = e.target.value; estado.verTodosAlertas = false; atualizar(); });
$("csv").addEventListener("click", baixarCsv);
$("mais-alertas").addEventListener("click", () => { estado.verTodosAlertas = !estado.verTodosAlertas; desenharEventos(estado.alertas); });
document.addEventListener("click", () => {
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
}, { once: true });
let larguraAntes = innerWidth;
addEventListener("resize", () => { if (Math.abs(innerWidth - larguraAntes) > 40) { larguraAntes = innerWidth; const s = sensorAtual(); if (s) desenharRio(s, s.ultima_leitura?.nivel_cm); } });

atualizar();
setInterval(verificarNovidade, (window.CONFIG.VERIFICAR_NOVIDADE_SEG || 3) * 1000);
setInterval(atualizar, window.CONFIG.ATUALIZAR_A_CADA_SEG * 1000); // ciclo completo (atualiza "há X min" etc.)
document.addEventListener("visibilitychange", () => { if (!document.hidden) verificarNovidade(); });
