/*
 * Monitor de Nível dos Rios - ESP32 -> servidor do professor (site do projeto)
 *
 * O que o programa faz:
 *   1. Conecta no Wi-Fi.
 *   2. A cada INTERVALO_MS mede o nível do rio com o sensor ultrassônico.
 *   3. Envia a leitura para https://nivelada.inpe.ceesp.ufsm.br/api/leituras,
 *      o servidor que alimenta o site. O ESP32 se autentica ("faz login")
 *      com a chave de API no cabeçalho X-API-Key.
 *
 * Por que não usa o usuário/senha do SSH: o SSH é o login de uma pessoa no
 * terminal do servidor. O site recebe dados por HTTPS e só aceita quem manda
 * a chave certa. A chave fica no servidor em ~/.monitor-rios.env.
 *
 * Sensor e ligações:
 *   Sensor TRIG -> GPIO 25        
 *   Sensor ECHO -> GPIO 26
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <time.h>

// ============================ CONFIGURAÇÕES ============================

// --- Wi-Fi (só redes 2,4 GHz) ---
const char* WIFI_SSID  = "NOME_DA_REDE";
const char* WIFI_SENHA = "SENHA_DA_REDE";

// --- Servidor do professor (onde o site do projeto está rodando) ---
const char* ENVIO_URL = "https://nivelada.inpe.ceesp.ufsm.br/api/leituras";

// --- "Login" do ESP32 no servidor: a chave de API ---
// O ESP32 NÃO usa o usuário/senha do SSH. Ele se identifica com a chave que
// o implantar.sh gerou. Para ver a chave, entre no servidor pelo SSH e rode:
//     cat ~/.monitor-rios.env
// e copie o que vem depois de API_KEY=
const char* API_KEY = "COLE_A_CHAVE_AQUI";

// --- Identificação e medição ---
const char* SENSOR_ID = "rio-01";          // nome do sensor que aparece no site
const float ALTURA_SENSOR_CM = 500.0;      // do sensor até o zero de referência do rio
const unsigned long INTERVALO_MS = 600000; // leitura a cada 10 minutos

const int PINO_TRIG = 25;
const int PINO_ECHO = 26;
const int AMOSTRAS  = 7;                   // leituras por medição (usa a mediana)
const float DIST_MIN_CM = 20.0;            // JSN-SR04T não mede abaixo de ~20 cm
const float DIST_MAX_CM = 600.0;

// Mostrar no Monitor Serial as respostas completas do servidor
const bool DEPURAR = true;
// ========================================================================

unsigned long ultimoEnvio = 0;

// ---------------------------- Medição ----------------------------------

float medirDistanciaCm() {
  digitalWrite(PINO_TRIG, LOW);
  delayMicroseconds(4);
  digitalWrite(PINO_TRIG, HIGH);
  delayMicroseconds(20);                   // JSN-SR04T gosta de pulso >10 µs
  digitalWrite(PINO_TRIG, LOW);

  unsigned long duracao = pulseIn(PINO_ECHO, HIGH, 40000UL); // timeout ~6,8 m
  if (duracao == 0) return -1;
  return duracao * 0.0343f / 2.0f;         // som ~343 m/s, ida e volta /2
}

// Várias leituras, devolve a mediana (descarta ondas, folhas, respingos)
float medirDistanciaFiltrada() {
  float v[AMOSTRAS];
  int n = 0;
  for (int i = 0; i < AMOSTRAS; i++) {
    float d = medirDistanciaCm();
    if (d >= DIST_MIN_CM && d <= DIST_MAX_CM) v[n++] = d;
    delay(80);
  }
  if (n == 0) return -1;
  for (int i = 1; i < n; i++) {
    float x = v[i]; int j = i - 1;
    while (j >= 0 && v[j] > x) { v[j + 1] = v[j]; j--; }
    v[j + 1] = x;
  }
  return v[n / 2];
}

// ---------------------------- Rede -------------------------------------

void conectarWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;
  Serial.printf("Conectando em %s", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_SENHA);
  unsigned long inicio = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - inicio < 20000) {
    delay(500);
    Serial.print(".");
  }
  Serial.println(WiFi.status() == WL_CONNECTED ? " ok" : " falhou");
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("IP: "); Serial.println(WiFi.localIP());
    configTime(0, 0, "pool.ntp.org", "time.google.com"); // hora em UTC
  }
}

String agoraIso() {
  struct tm t;
  if (!getLocalTime(&t, 2000)) return "";
  char buf[25];
  strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &t);
  return String(buf);
}

// Abre a conexão (http ou https)
void abrir(HTTPClient& http, WiFiClientSecure& clienteTls, const char* url) {
  if (strncmp(url, "https", 5) == 0) {
    clienteTls.setInsecure();
    http.begin(clienteTls, url);
  } else {
    http.begin(url);
  }
  http.setTimeout(15000);
}

// Coloca o texto entre aspas para usá-lo como valor em um JSON.
// Dentro do texto, transforma " em \" e \ em \\.
String jsonTexto(const String& s) {
  String r = "\"";
  for (unsigned int i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '"' || c == '\\') r += '\\';
    r += c;
  }
  return r + "\"";
}

// ---------------------------- Envio ------------------------------------

// Formato que o servidor do site espera (POST /api/leituras).
// Obrigatórios: sensor_id e nivel_cm. Os outros são opcionais.
String montarJsonLeitura(float nivelCm, float distanciaCm) {
  String ts = agoraIso();
  String json = "{";
  json += "\"sensor_id\":" + jsonTexto(SENSOR_ID) + ",";
  json += "\"nivel_cm\":" + String(nivelCm, 1) + ",";
  json += "\"distancia_cm\":" + String(distanciaCm, 1) + ",";
  json += "\"rssi\":" + String(WiFi.RSSI());
  if (ts.length() > 0) json += ",\"timestamp\":\"" + ts + "\"";
  json += "}";
  return json;
}

bool enviarLeitura(float nivelCm, float distanciaCm) {
  HTTPClient http;
  WiFiClientSecure clienteTls;
  abrir(http, clienteTls, ENVIO_URL);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-Key", API_KEY);    // "loga" o ESP32 no servidor

  String json = montarJsonLeitura(nivelCm, distanciaCm);
  int codigo = http.POST(json);
  Serial.printf("POST %s -> %d\n", json.c_str(), codigo);
  if (codigo > 0) {
    String r = http.getString();
    if (DEPURAR && r.length()) Serial.println(r);
  } else {
    Serial.printf("Erro de conexão: %s\n", http.errorToString(codigo).c_str());
  }
  http.end();

  if (codigo == 401) Serial.println("Chave recusada: confira API_KEY (cat ~/.monitor-rios.env no servidor).");
  if (codigo == 502) Serial.println("Servidor sem resposta (502): o serviço do site está parado no servidor.");
  return codigo >= 200 && codigo < 300;
}

// ---------------------------- Principal --------------------------------

void setup() {
  Serial.begin(115200);
  delay(500);
  pinMode(PINO_TRIG, OUTPUT);
  pinMode(PINO_ECHO, INPUT);
  conectarWiFi();
}

void loop() {
  if (ultimoEnvio != 0 && millis() - ultimoEnvio < INTERVALO_MS) return;
  ultimoEnvio = millis();

  float dist = medirDistanciaFiltrada();
  if (dist < 0) {
    Serial.println("Leitura inválida (sem eco). Confira ligações e posição do sensor.");
    return;
  }
  float nivel = ALTURA_SENSOR_CM - dist;
  Serial.printf("Distância: %.1f cm | Nível: %.1f cm\n", dist, nivel);

  conectarWiFi();
  if (WiFi.status() == WL_CONNECTED) {
    if (!enviarLeitura(nivel, dist)) Serial.println("Falha no envio.");
  }
}
