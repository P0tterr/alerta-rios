// Única parte do site que conhece as rotas do servidor.
// Se o servidor oficial usar outros nomes/formatos, ajuste só este arquivo.
const API = (() => {
  const base = () => (window.CONFIG.API_BASE || "").replace(/\/$/, "");

  async function get(caminho, params = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null));
    const r = await fetch(`${base()}${caminho}${qs.toString() ? "?" + qs : ""}`);
    if (!r.ok) throw new Error(`${caminho}: HTTP ${r.status}`);
    return r.json();
  }

  return {
    // -> [{sensor_id, nome, limiares:{atencao,alerta,emergencia}, ultima_leitura:{nivel_cm,timestamp}|null, status}]
    sensores: () => get("/api/sensores"),
    // -> [{nivel_cm, timestamp}] em ordem cronológica
    leituras: (sensor_id, desde, ate) =>
      get("/api/leituras", { sensor_id, desde: desde?.toISOString(), ate: ate?.toISOString(), limite: 20000 }),
    // -> [{id, sensor_id, nivel, nivel_cm, mensagem, timestamp}] mais novo primeiro
    alertas: (sensor_id) => get("/api/alertas", { sensor_id, limite: 50 }),
  };
})();
