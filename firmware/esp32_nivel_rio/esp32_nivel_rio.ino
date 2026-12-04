/*
 * Monitor de Nível dos Rios - ESP32 + sensor ultrassônico
 *
 * Sensor: JSN-SR04T (à prova d'água, recomendado) ou HC-SR04 (para testes em bancada).
 * Ligações (ESP32 DevKit):
 *   Sensor VCC  -> 5V (VIN)
 *   Sensor GND  -> GND
 *   Sensor TRIG -> GPIO 5
 *   Sensor ECHO -> GPIO 18  (ATENÇÃO: ECHO sai em 5 V; use divisor de tensão
 *                            1 kΩ + 2 kΩ para baixar para ~3,3 V)
 *
 * Bibliotecas: só as que já vêm com o pacote "esp32" da Espressif na Arduino IDE
 * (WiFi, HTTPClient, time). Nenhuma biblioteca extra.
 *
 * Envia a cada INTERVALO_MS um POST JSON para SERVIDOR_URL (contrato no README).
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <time.h>

// ======================= CONFIGURE AQUI =======================
const char* WIFI_SSID     = "NOME_DA_REDE";
const char* WIFI_SENHA    = "SENHA_DA_REDE";
const char* SERVIDOR_URL  = "https://nivelada.inpe.ceesp.ufsm.br/api/leituras";
// Para testar no servidor provisório da sua máquina: "http://IP_DO_PC:8000/api/leituras"
const char* API_KEY       = "";            // cole aqui a chave que o implantar.sh mostrou
const char* SENSOR_ID     = "rio-01";

const float ALTURA_SENSOR_CM = 500.0;      // do sensor até o zero de referência do rio
const unsigned long INTERVALO_MS = 60000;  // 1 leitura por minuto

const int PINO_TRIG = 5;
const int PINO_ECHO = 18;
const int AMOSTRAS  = 7;                   // leituras por medição (usa a mediana)
const float DIST_MIN_CM = 20.0;            // JSN-SR04T não mede abaixo de ~20 cm
const float DIST_MAX_CM = 600.0;
// ==============================================================

unsigned long ultimoEnvio = 0;

float medirDistanciaCm() {
  digitalWrite(PINO_TRIG, LOW);
  delayMicroseconds(4);
  digitalWrite(PINO_TRIG, HIGH);
  delayMicroseconds(20);                   // JSN-SR04T gosta de pulso >10 µs
  digitalWrite(PINO_TRIG, LOW);

  unsigned long duracao = pulseIn(PINO_ECHO, HIGH, 40000UL); // timeout ~6,8 m
  if (duracao == 0) return -1;
  // velocidade do som ~343 m/s a 20 °C -> 0,0343 cm/µs, ida e volta /2
  return duracao * 0.0343f / 2.0f;
}

// Faz várias leituras e devolve a mediana (descarta ondas, folhas, respingos)
float medirDistanciaFiltrada() {
  float v[AMOSTRAS];
  int n = 0;
  for (int i = 0; i < AMOSTRAS; i++) {
    float d = medirDistanciaCm();
    if (d >= DIST_MIN_CM && d <= DIST_MAX_CM) v[n++] = d;
    delay(80);
  }
  if (n == 0) return -1;
  // ordenação simples (poucos elementos)
  for (int i = 1; i < n; i++) {
    float x = v[i]; int j = i - 1;
    while (j >= 0 && v[j] > x) { v[j + 1] = v[j]; j--; }
    v[j + 1] = x;
  }
  return v[n / 2];
}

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

// Data/hora ISO 8601 em UTC, ou "" se o relógio ainda não sincronizou
String agoraIso() {
  struct tm t;
  if (!getLocalTime(&t, 2000)) return "";
  char buf[25];
  strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &t);
  return String(buf);
}

bool enviarLeitura(float nivelCm, float distanciaCm) {
  HTTPClient http;
  WiFiClientSecure clienteTls;
  if (strncmp(SERVIDOR_URL, "https", 5) == 0) {
    // Simplificação para o projeto de aula: aceita o certificado sem validar.
    // Em produção, use clienteTls.setCACert(...) com o certificado raiz do site.
    clienteTls.setInsecure();
    http.begin(clienteTls, SERVIDOR_URL);
  } else {
    http.begin(SERVIDOR_URL);
  }
  http.addHeader("Content-Type", "application/json");
  if (strlen(API_KEY) > 0) http.addHeader("X-API-Key", API_KEY);

  String ts = agoraIso();
  String json = "{";
  json += "\"sensor_id\":\"" + String(SENSOR_ID) + "\",";
  json += "\"nivel_cm\":" + String(nivelCm, 1) + ",";
  json += "\"distancia_cm\":" + String(distanciaCm, 1) + ",";
  json += "\"rssi\":" + String(WiFi.RSSI());
  if (ts.length() > 0) json += ",\"timestamp\":\"" + ts + "\"";
  json += "}";

  int codigo = http.POST(json);
  Serial.printf("POST %s -> %d\n", json.c_str(), codigo);
  if (codigo > 0) Serial.println(http.getString());
  http.end();
  return codigo >= 200 && codigo < 300;
}

void setup() {
  Serial.begin(115200);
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
