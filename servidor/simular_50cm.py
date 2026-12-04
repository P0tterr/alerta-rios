"""
Simulação temporária do ESP32 (enquanto o envio real não funciona).

  python3 simular_50cm.py preencher            # preenche de hoje 04:00 (Brasília) até agora
  python3 simular_50cm.py preencher --desde 06:30
  python3 simular_50cm.py continuo             # envia 1 leitura a cada 10 min, para sempre

Nível em torno de 50 cm (variação pequena, entre ~46 e ~54 cm).
Lê a API_KEY e a PORTA de ~/.monitor-rios.env, então não precisa passar nada.
Não duplica: horários que já têm leitura (±5 min) são pulados no preenchimento.
"""
import argparse
import json
import os
import random
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone

BRASILIA = timezone(timedelta(hours=-3))
SENSOR = "rio-01"
MEDIA = 50.0
INTERVALO_MIN = 10


def ler_env():
    env = {}
    caminho = os.path.expanduser("~/.monitor-rios.env")
    if os.path.exists(caminho):
        for linha in open(caminho):
            if "=" in linha and not linha.startswith("#"):
                k, v = linha.strip().split("=", 1)
                env[k] = v.strip().strip('"')
    return env


ENV = ler_env()
URL = os.environ.get("URL", f"http://127.0.0.1:{ENV.get('PORTA', '80')}")
CHAVE = os.environ.get("API_KEY", ENV.get("API_KEY", ""))


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def enviar(nivel, quando=None):
    dados = {
        "sensor_id": SENSOR,
        "nivel_cm": nivel,
        "distancia_cm": round(500 - nivel, 1),
        "rssi": random.randint(-75, -58),
    }
    if quando:
        dados["timestamp"] = iso(quando)
    req = urllib.request.Request(
        URL + "/api/leituras",
        data=json.dumps(dados).encode(),
        headers={"Content-Type": "application/json", "X-API-Key": CHAVE},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read())


class Nivel:
    """Passeio aleatório suave preso em torno de 50 cm."""

    def __init__(self):
        self.v = MEDIA + random.uniform(-1.5, 1.5)

    def proximo(self):
        self.v += 0.3 * (MEDIA - self.v) + random.gauss(0, 0.8)
        self.v = max(MEDIA - 4, min(MEDIA + 4, self.v))
        return round(self.v, 1)


def preencher(desde_hhmm):
    h, m = map(int, desde_hhmm.split(":"))
    agora = datetime.now(timezone.utc)
    inicio = datetime.now(BRASILIA).replace(hour=h, minute=m, second=0, microsecond=0)
    q = f"{URL}/api/leituras?sensor_id={SENSOR}&desde={iso(inicio - timedelta(minutes=5))}&limite=50000"
    with urllib.request.urlopen(q, timeout=15) as r:
        existentes = [datetime.fromisoformat(x["timestamp"].replace("Z", "+00:00")) for x in json.loads(r.read())]
    nivel = Nivel()
    t, enviadas, puladas = inicio, 0, 0
    while t <= agora:
        valor = nivel.proximo()
        if any(abs((e - t).total_seconds()) < 300 for e in existentes):
            puladas += 1
        else:
            enviar(valor, t)
            enviadas += 1
        t += timedelta(minutes=INTERVALO_MIN)
    print(f"OK: {enviadas} leituras criadas de {inicio:%d/%m %H:%M} até agora (Brasília); "
          f"{puladas} horários já tinham leitura e foram pulados.")


def continuo():
    print(f"Simulação contínua: {SENSOR} a cada {INTERVALO_MIN} min em {URL}", flush=True)
    nivel = Nivel()
    while True:
        # espera o próximo múltiplo de 10 min (xx:00, xx:10, xx:20...)
        time.sleep(INTERVALO_MIN * 60 - (time.time() % (INTERVALO_MIN * 60)) + 2)
        valor = nivel.proximo()
        try:
            r = enviar(valor)
            print(f"{datetime.now(BRASILIA):%d/%m %H:%M} enviado {valor} cm -> {r}", flush=True)
        except Exception as e:  # servidor fora do ar etc.: tenta de novo na próxima
            print(f"{datetime.now(BRASILIA):%d/%m %H:%M} falhou: {e}", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("modo", choices=["preencher", "continuo"])
    p.add_argument("--desde", default="04:00", help="HH:MM de hoje, horário de Brasília")
    a = p.parse_args()
    if not CHAVE:
        sys.exit("ERRO: API_KEY não encontrada em ~/.monitor-rios.env")
    preencher(a.desde) if a.modo == "preencher" else continuo()
