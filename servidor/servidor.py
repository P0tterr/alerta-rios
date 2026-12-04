"""
Servidor PROVISÓRIO do Monitor de Nível dos Rios.

Só usa a biblioteca padrão do Python (http.server + sqlite3), então roda com
`python3 servidor.py` sem instalar nada. Implementa o contrato do README e também
serve o site da pasta ../site, para tudo funcionar num endereço só.

Quando o servidor oficial chegar, ele substitui este arquivo; o site e o ESP
continuam iguais desde que o contrato seja respeitado.
"""
import json
import os
import sqlite3
import sys
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

PORTA = int(os.environ.get("PORTA", "8000"))
API_KEY = os.environ.get("API_KEY", "")  # vazio = não exige chave
BASE = os.path.dirname(os.path.abspath(__file__))
DB = os.environ.get("DB", os.path.join(BASE, "dados.db"))
PASTA_SITE = os.path.join(BASE, "..", "site")

# Altura máxima do rio = 292 cm. Cotas proporcionais às antigas (250/300/350 numa escala de 450):
# atenção ≈ 56%, alerta ≈ 67%, emergência ≈ 78% da altura máxima.
ALTURA_MAXIMA_CM = 292
LIMIARES_PADRAO = {"atencao": 162, "alerta": 195, "emergencia": 227}
LIMIARES_ANTIGOS = (250, 300, 350)
HISTERESE_CM = 5
FAIXAS = ["normal", "atencao", "alerta", "emergencia"]
NOMES_FAIXA = {"normal": "NORMAL", "atencao": "ATENÇÃO", "alerta": "ALERTA", "emergencia": "EMERGÊNCIA"}


def conectar():
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    return con


def criar_tabelas():
    with conectar() as con:
        con.executescript(
            """
            CREATE TABLE IF NOT EXISTS sensores (
                sensor_id TEXT PRIMARY KEY,
                nome TEXT,
                atencao REAL, alerta REAL, emergencia REAL
            );
            CREATE TABLE IF NOT EXISTS leituras (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sensor_id TEXT NOT NULL,
                nivel_cm REAL NOT NULL,
                distancia_cm REAL,
                rssi INTEGER,
                timestamp TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_leituras ON leituras(sensor_id, timestamp);
            CREATE TABLE IF NOT EXISTS alertas (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sensor_id TEXT NOT NULL,
                nivel TEXT NOT NULL,
                nivel_cm REAL NOT NULL,
                mensagem TEXT NOT NULL,
                timestamp TEXT NOT NULL
            );
            """
        )
        # Sensores que ainda estão com as cotas antigas de fábrica passam para as novas.
        # (Cotas ajustadas à mão pelo PUT /api/sensores não são tocadas.)
        con.execute(
            "UPDATE sensores SET atencao=?, alerta=?, emergencia=? WHERE atencao=? AND alerta=? AND emergencia=?",
            (*LIMIARES_PADRAO.values(), *LIMIARES_ANTIGOS),
        )


def agora_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def normalizar_ts(ts):
    """Aceita ISO 8601 com Z ou offset; devolve sempre UTC 'YYYY-MM-DDTHH:MM:SSZ'."""
    dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def obter_sensor(con, sensor_id):
    row = con.execute("SELECT * FROM sensores WHERE sensor_id=?", (sensor_id,)).fetchone()
    if row is None:
        con.execute(
            "INSERT INTO sensores VALUES (?,?,?,?,?)",
            (sensor_id, sensor_id, *LIMIARES_PADRAO.values()),
        )
        row = con.execute("SELECT * FROM sensores WHERE sensor_id=?", (sensor_id,)).fetchone()
    return row


def classificar(nivel, s):
    if nivel >= s["emergencia"]:
        return "emergencia"
    if nivel >= s["alerta"]:
        return "alerta"
    if nivel >= s["atencao"]:
        return "atencao"
    return "normal"


def sensor_json(con, s):
    ult = con.execute(
        "SELECT nivel_cm, timestamp FROM leituras WHERE sensor_id=? ORDER BY timestamp DESC LIMIT 1",
        (s["sensor_id"],),
    ).fetchone()
    return {
        "sensor_id": s["sensor_id"],
        "nome": s["nome"],
        "limiares": {"atencao": s["atencao"], "alerta": s["alerta"], "emergencia": s["emergencia"]},
        "ultima_leitura": dict(ult) if ult else None,
        "status": classificar(ult["nivel_cm"], s) if ult else "sem_dados",
    }


def registrar_leitura(dados):
    sensor_id = str(dados["sensor_id"])
    nivel = float(dados["nivel_cm"])
    ts = normalizar_ts(dados["timestamp"]) if dados.get("timestamp") else agora_iso()
    with conectar() as con:
        s = obter_sensor(con, sensor_id)
        # faixa atual = a do último alerta registrado (começa em "normal")
        ultimo_alerta = con.execute(
            "SELECT nivel FROM alertas WHERE sensor_id=? ORDER BY timestamp DESC, id DESC LIMIT 1",
            (sensor_id,),
        ).fetchone()
        cur = con.execute(
            "INSERT INTO leituras (sensor_id, nivel_cm, distancia_cm, rssi, timestamp) VALUES (?,?,?,?,?)",
            (sensor_id, nivel, dados.get("distancia_cm"), dados.get("rssi"), ts),
        )
        status = classificar(nivel, s)
        status_ant = ultimo_alerta["nivel"] if ultimo_alerta else "normal"
        # Histerese: para BAIXAR de faixa, o nível precisa ficar HISTERESE_CM abaixo
        # do limiar. Evita uma enxurrada de alertas quando o rio fica oscilando no limite.
        if FAIXAS.index(status) < FAIXAS.index(status_ant) and nivel > s[status_ant] - HISTERESE_CM:
            status_mudou = False
        else:
            status_mudou = status != status_ant
        if status_mudou:
            verbo = "subiu" if FAIXAS.index(status) > FAIXAS.index(status_ant) else "baixou"
            msg = f"Nível {verbo} para {NOMES_FAIXA[status]} ({nivel:.0f} cm)"
            con.execute(
                "INSERT INTO alertas (sensor_id, nivel, nivel_cm, mensagem, timestamp) VALUES (?,?,?,?,?)",
                (sensor_id, status, nivel, msg, ts),
            )
        return {"ok": True, "id": cur.lastrowid, "status": status}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=PASTA_SITE, **kw)

    def end_headers(self):
        # CORS liberado: o site pode estar em outro endereço durante os testes
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-API-Key")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
        super().end_headers()

    def responder(self, codigo, obj):
        corpo = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(codigo)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(corpo)))
        self.end_headers()
        self.wfile.write(corpo)

    def ler_json(self):
        n = int(self.headers.get("Content-Length", 0))
        return json.loads(self.rfile.read(n) or b"{}")

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        url = urlparse(self.path)
        if not url.path.startswith("/api/"):
            return super().do_GET()  # arquivos do site
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        with conectar() as con:
            if url.path == "/api/sensores":
                sensores = con.execute("SELECT * FROM sensores ORDER BY sensor_id").fetchall()
                return self.responder(200, [sensor_json(con, s) for s in sensores])

            if url.path == "/api/leituras":
                sql = "SELECT nivel_cm, timestamp FROM leituras WHERE sensor_id=?"
                args = [q.get("sensor_id", "")]
                if "desde" in q:
                    sql += " AND timestamp>=?"; args.append(normalizar_ts(q["desde"]))
                if "ate" in q:
                    sql += " AND timestamp<=?"; args.append(normalizar_ts(q["ate"]))
                limite = min(int(q.get("limite", 5000)), 50000)
                # pega as N mais recentes do intervalo e devolve em ordem cronológica
                sql = f"SELECT * FROM ({sql} ORDER BY timestamp DESC LIMIT ?) ORDER BY timestamp"
                args.append(limite)
                return self.responder(200, [dict(r) for r in con.execute(sql, args)])

            if url.path == "/api/alertas":
                sql = "SELECT * FROM alertas"
                args = []
                if "sensor_id" in q:
                    sql += " WHERE sensor_id=?"; args.append(q["sensor_id"])
                sql += " ORDER BY timestamp DESC LIMIT ?"
                args.append(min(int(q.get("limite", 50)), 1000))
                return self.responder(200, [dict(r) for r in con.execute(sql, args)])

        self.responder(404, {"erro": "rota não encontrada"})

    def do_POST(self):
        if urlparse(self.path).path != "/api/leituras":
            return self.responder(404, {"erro": "rota não encontrada"})
        if API_KEY and self.headers.get("X-API-Key") != API_KEY:
            return self.responder(401, {"erro": "chave inválida"})
        try:
            dados = self.ler_json()
            if "sensor_id" not in dados or "nivel_cm" not in dados:
                return self.responder(400, {"erro": "sensor_id e nivel_cm são obrigatórios"})
            self.responder(201, registrar_leitura(dados))
        except (ValueError, TypeError) as e:
            self.responder(400, {"erro": f"dados inválidos: {e}"})

    def do_PUT(self):
        partes = urlparse(self.path).path.strip("/").split("/")
        if len(partes) != 3 or partes[:2] != ["api", "sensores"]:
            return self.responder(404, {"erro": "rota não encontrada"})
        if API_KEY and self.headers.get("X-API-Key") != API_KEY:
            return self.responder(401, {"erro": "chave inválida"})
        dados = self.ler_json()
        with conectar() as con:
            s = obter_sensor(con, partes[2])
            lim = {**{k: s[k] for k in LIMIARES_PADRAO}, **dados.get("limiares", {})}
            con.execute(
                "UPDATE sensores SET nome=?, atencao=?, alerta=?, emergencia=? WHERE sensor_id=?",
                (dados.get("nome", s["nome"]), lim["atencao"], lim["alerta"], lim["emergencia"], partes[2]),
            )
            self.responder(200, sensor_json(con, obter_sensor(con, partes[2])))

    def log_message(self, fmt, *args):
        if "/api/" in (args[0] if args else ""):
            sys.stderr.write("%s\n" % (fmt % args))


if __name__ == "__main__":
    criar_tabelas()
    print(f"API + site em http://localhost:{PORTA}  (banco: {DB})")
    ThreadingHTTPServer(("0.0.0.0", PORTA), Handler).serve_forever()
