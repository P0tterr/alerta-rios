// Endereço da API. "" = mesmo endereço do site (quando o servidor serve o site).
// Ex.: quando o servidor oficial chegar: "https://meu-servidor.com"
window.CONFIG = {
  API_BASE: "",
  // De quantos em quantos segundos o site pergunta se chegou leitura nova
  // (quando chega, a página atualiza na hora)
  VERIFICAR_NOVIDADE_SEG: 3,
  // Atualização completa de segurança (textos como "há 5 min")
  ATUALIZAR_A_CADA_SEG: 30,
  // Leituras mais antigas que isso deixam o sensor como "sem sinal"
  SEM_SINAL_APOS_MIN: 25,   // ESP envia a cada 10 min; 25 = tolera 1 envio perdido
  // Altura máxima do rio (cm): topo do desenho do rio, da barra de faixas e do gráfico
  ALTURA_MAXIMA_CM: 292,
};
