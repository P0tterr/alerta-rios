/*
 * Monitor de Nível dos Rios - ESP32 -> SERVIDOR DO PROFESSOR (com login)
 *
 * O que este programa faz:
 *   1. Conecta no Wi-Fi.
 *   2. Faz LOGIN no servidor do professor (usuário + senha) e guarda o token
 *      ou cookie de sessão que o servidor devolver.
 *   3. A cada INTERVALO_MS mede o nível do rio e envia para o servidor,
 *      junto com o token/cookie.
 *   4. Se o servidor responder 401/403 (sessão expirada), faz login de novo
 *      e reenvia a leitura.
 *
 * Sensor e ligações: iguais ao firmware esp32_nivel_rio.ino
 *   Sensor VCC  -> 5V (VIN)      Sensor GND  -> GND
 *   Sensor TRIG -> GPIO 5        Sensor ECHO -> GPIO 18 (divisor 1 kΩ + 2 kΩ!)
 *
 * Bibliotecas: só as que vêm com o pacote "esp32" da Espressif. Nada extra.
 *
 * Tudo que depende do servidor do professor está no bloco CONFIGURE AQUI
 * e na função montarJsonLeitura(). Não precisa mexer no resto.
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <time.h>

// ============================ CONFIGURE AQUI ============================

// --- Wi-Fi ---
const char* WIFI_SSID  = "NOME_DA_REDE";
const char* WIFI_SENHA = "SENHA_DA_REDE";

// --- Endereços do servidor do professor ---
const char* LOGIN_URL = "https://ENDERECO_DO_PROFESSOR/api/login";    // onde faz login
const char* ENVIO_URL = "https://ENDERECO_DO_PROFESSOR/api/leituras"; // onde manda os dados

// --- Login (preencha só na sua cópia, não compartilhe a senha) ---
const char* LOGIN_USUARIO = "SEU_USUARIO";
const char* LOGIN_SENHA   = "SUA_SENHA";

// Como o servidor recebe o login:
//   LOGIN_JSON -> corpo {"username":"...","password":"..."}   (mais comum em APIs)
//   LOGIN_FORM -> corpo username=...&password=...              (formulário HTML)
enum FormatoLogin { LOGIN_JSON, LOGIN_FORM };
const FormatoLogin FORMATO_LOGIN = LOGIN_JSON;

// Nome dos campos de usuário e senha que o servidor espera
const char* CAMPO_USUARIO = "username";
const char* CAMPO_SENHA   = "password";

// Como o servidor "lembra" que você fez login:
//   AUTH_TOKEN  -> login devolve JSON com um token; o envio usa
//                  cabeçalho "Authorization: Bearer <token>"
//   AUTH_COOKIE -> login devolve um cookie (Set-Cookie); o envio manda o cookie
//   AUTH_BASIC  -> não há rota de login; cada envio leva usuário e senha
//                  (HTTP Basic). Nesse caso LOGIN_URL é ignorado.
enum ModoAuth { AUTH_TOKEN, AUTH_COOKIE, AUTH_BASIC };
const ModoAuth MODO_AUTH = AUTH_TOKEN;

// Só para AUTH_TOKEN: nome do campo do JSON de resposta que traz o token
// (ex.: {"token":"abc..."} ou {"access_token":"abc..."})
const char* CAMPO_TOKEN    = "token";
const char* PREFIXO_TOKEN  = "Bearer ";   // o que vai antes do token no cabeçalho
const char* CABECALHO_AUTH = "Authorization";

// Refazer login de tempos em tempos, mesmo sem erro (0 = só quando der 401/403)
const unsigned long RENOVAR_LOGIN_MS = 0;

// --- Identificação e medição ---
const char* SENSOR_ID = "rio-01";
const float ALTURA_SENSOR_CM = 500.0;      // do sensor até o zero de referência do rio
const unsigned long INTERVALO_MS = 60000;  // 1 leitura por minuto

const int PINO_TRIG = 5;
const int PINO_ECHO = 18;
const int AMOSTRAS  = 7;                   // leituras por medição (usa a mediana)
const float DIST_MIN_CM = 20.0;            // JSN-SR04T não mede abaixo de ~20 cm
const float DIST_MAX_CM = 600.0;

// Mostrar no Monitor Serial as respostas completas do servidor (bom para testar)
const bool DEPURAR = true;
// ========================================================================

String credencial = "";            // token ou cookie guardado depois do login
unsigned long momentoLogin = 0;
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

// Abre a conexão (http ou https). Para o projeto de aula aceita qualquer
// certificado; em produção use clienteTls.setCACert(...).
void abrir(HTTPClient& http, WiFiClientSecure& clienteTls, const char* url) {
  if (strncmp(url, "https", 5) == 0) {
    clienteTls.setInsecure();
    http.begin(clienteTls, url);
  } else {
    http.begin(url);
  }
  http.setTimeout(15000);
}

// Escapa aspas e barras para colocar texto dentro de JSON
String jsonTexto(const String& s) {
  String r = "\"";
  for (unsigned int i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '"' || c == '\\') r += '\\';
    r += c;
  }
  return r + "\"";
}

// Codifica texto para formulário (application/x-www-form-urlencoded)
String urlEncode(const String& s) {
  String r = "";
  const char* hex = "0123456789ABCDEF";
  for (unsigned int i = 0; i < s.length(); i++) {
    char c = s[i];
    if (isalnum((unsigned char)c) || c == '-' || c == '_' || c == '.' || c == '~') r += c;
    else { r += '%'; r += hex[(c >> 4) & 0xF]; r += hex[c & 0xF]; }
  }
  return r;
}

// Procura "campo":"valor" no JSON e devolve o valor (sem biblioteca extra)
String extrairCampoJson(const String& json, const char* campo) {
  String chave = String("\"") + campo + "\"";
  int p = json.indexOf(chave);
  if (p < 0) return "";
  p = json.indexOf(':', p + chave.length());
  if (p < 0) return "";
  p++;
  while (p < (int)json.length() && (json[p] == ' ' || json[p] == '\n' || json[p] == '\r' || json[p] == '\t')) p++;
  if (p >= (int)json.length()) return "";
  if (json[p] == '"') {
    int fim = json.indexOf('"', p + 1);
    return fim < 0 ? "" : json.substring(p + 1, fim);
  }
  int fim = p;
  while (fim < (int)json.length() && json[fim] != ',' && json[fim] != '}') fim++;
  String v = json.substring(p, fim);
  v.trim();
  return v;
}

// ---------------------------- Login ------------------------------------

bool fazerLogin() {
  if (MODO_AUTH == AUTH_BASIC) return true;   // não tem login separado

  HTTPClient http;
  WiFiClientSecure clienteTls;
  abrir(http, clienteTls, LOGIN_URL);

  const char* cabecalhos[] = { "Set-Cookie" };
  http.collectHeaders(cabecalhos, 1);

  String corpo;
  if (FORMATO_LOGIN == LOGIN_JSON) {
    http.addHeader("Content-Type", "application/json");
    corpo = "{" + jsonTexto(CAMPO_USUARIO) + ":" + jsonTexto(LOGIN_USUARIO) + "," +
                  jsonTexto(CAMPO_SENHA)   + ":" + jsonTexto(LOGIN_SENHA)   + "}";
  } else {
    http.addHeader("Content-Type", "application/x-www-form-urlencoded");
    corpo = urlEncode(CAMPO_USUARIO) + "=" + urlEncode(LOGIN_USUARIO) + "&" +
            urlEncode(CAMPO_SENHA)   + "=" + urlEncode(LOGIN_SENHA);
  }

  int codigo = http.POST(corpo);
  String resposta = codigo > 0 ? http.getString() : "";
  Serial.printf("LOGIN %s -> %d\n", LOGIN_URL, codigo);
  if (DEPURAR && resposta.length()) Serial.println(resposta);

  bool ok = false;
  if (codigo >= 200 && codigo < 400) {
    if (MODO_AUTH == AUTH_TOKEN) {
      String token = extrairCampoJson(resposta, CAMPO_TOKEN);
      if (token.length()) { credencial = token; ok = true; }
      else Serial.printf("Login respondeu, mas sem o campo \"%s\". Confira CAMPO_TOKEN.\n", CAMPO_TOKEN);
    } else { // AUTH_COOKIE
      String c = http.header("Set-Cookie");
      int pv = c.indexOf(';');
      if (pv > 0) c = c.substring(0, pv);   // guarda só "nome=valor"
      if (c.length()) { credencial = c; ok = true; }
      else Serial.println("Login respondeu, mas não mandou cookie. Talvez o modo seja AUTH_TOKEN.");
    }
  } else if (codigo == 401 || codigo == 403) {
    Serial.println("Usuário ou senha recusados.");
  } else if (codigo < 0) {
    Serial.printf("Erro de conexão: %s\n", http.errorToString(codigo).c_str());
  }
  http.end();

  if (ok) {
    momentoLogin = millis();
    Serial.println("Login feito.");
  } else {
    credencial = "";
  }
  return ok;
}

bool precisaLogin() {
  if (MODO_AUTH == AUTH_BASIC) return false;
  if (credencial.length() == 0) return true;
  return RENOVAR_LOGIN_MS > 0 && millis() - momentoLogin > RENOVAR_LOGIN_MS;
}

// ---------------------------- Envio ------------------------------------

// >>> AJUSTE AQUI os nomes dos campos para o formato que o professor pedir <<<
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

// Devolve o código HTTP (ou negativo em erro de conexão)
int postarLeitura(const String& json) {
  HTTPClient http;
  WiFiClientSecure clienteTls;
  abrir(http, clienteTls, ENVIO_URL);
  http.addHeader("Content-Type", "application/json");

  if (MODO_AUTH == AUTH_TOKEN)       http.addHeader(CABECALHO_AUTH, String(PREFIXO_TOKEN) + credencial);
  else if (MODO_AUTH == AUTH_COOKIE) http.addHeader("Cookie", credencial);
  else                               http.setAuthorization(LOGIN_USUARIO, LOGIN_SENHA);

  int codigo = http.POST(json);
  Serial.printf("POST %s -> %d\n", json.c_str(), codigo);
  if (codigo > 0) {
    String r = http.getString();
    if (DEPURAR && r.length()) Serial.println(r);
  } else {
    Serial.printf("Erro de conexão: %s\n", http.errorToString(codigo).c_str());
  }
  http.end();
  return codigo;
}

bool enviarLeitura(float nivelCm, float distanciaCm) {
  if (precisaLogin() && !fazerLogin()) return false;

  String json = montarJsonLeitura(nivelCm, distanciaCm);
  int codigo = postarLeitura(json);

  // Sessão expirou: faz login de novo e tenta mais uma vez
  if ((codigo == 401 || codigo == 403) && MODO_AUTH != AUTH_BASIC) {
    Serial.println("Sessão recusada, refazendo login...");
    credencial = "";
    if (!fazerLogin()) return false;
    codigo = postarLeitura(json);
  }
  return codigo >= 200 && codigo < 300;
}

// ---------------------------- Principal --------------------------------

void setup() {
  Serial.begin(115200);
  delay(500);
  pinMode(PINO_TRIG, OUTPUT);
  pinMode(PINO_ECHO, INPUT);
  conectarWiFi();
  if (WiFi.status() == WL_CONNECTED) fazerLogin();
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
