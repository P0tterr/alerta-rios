"""
Simulador: finge ser o ESP32 e envia leituras para a API.

  python3 simulador.py --dias 7           # gera 7 dias de histórico de uma vez
  python3 simulador.py --ao-vivo          # envia 1 leitura a cada 5 s (para ver o site mudando)
  python3 simulador.py --url http://IP:8000 --sensor rio-02

O nível simulado tem variação diária, chuva aleatória (cheias) e ruído,
de forma que passe pelos limiares e gere alertas.
"""
import argparse
import json
import math
import random
import time
import urllib.request
from datetime import datetime, timedelta, timezone


def enviar(url, dados, chave=""):
    req = urllib.request.Request(
        url + "/api/leituras",
        data=json.dumps(dados).encode(),
        headers={"Content-Type": "application/json", **({"X-API-Key": chave} if chave else {})},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())


class Rio:
    def __init__(self, base=105.0):
        self.base = base
        self.cheia = 0.0  # cm extras por causa de chuva

    def passo(self, t, minutos, forcar_cheia=False):
        if forcar_cheia:
            self.cheia += 110
        if random.random() < 0.0002 * minutos:  # começa uma chuva forte
            self.cheia += random.uniform(40, 100)
        self.cheia *= math.exp(-minutos / 900)  # rio baixa devagar (~15 h)
        diario = 7 * math.sin(2 * math.pi * (t.hour + t.minute / 60) / 24)
        return round(self.base + diario + self.cheia + random.gauss(0, 1.5), 1)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--url", default="http://localhost:8000")
    p.add_argument("--sensor", default="rio-01")
    p.add_argument("--chave", default="")
    p.add_argument("--dias", type=float, default=7)
    p.add_argument("--intervalo-min", type=int, default=10, help="minutos entre leituras no histórico")
    p.add_argument("--ao-vivo", action="store_true")
    a = p.parse_args()

    rio = Rio()
    if a.ao_vivo:
        print("Enviando a cada 5 s (Ctrl+C para parar)")
        while True:
            agora = datetime.now(timezone.utc)
            nivel = rio.passo(agora, 30)  # acelera o tempo do rio
            print(enviar(a.url, {"sensor_id": a.sensor, "nivel_cm": nivel}, a.chave), nivel)
            time.sleep(5)

    fim = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    t = fim - timedelta(days=a.dias)
    cheia_em = fim - timedelta(hours=30)  # garante uma cheia no histórico para aparecer alerta
    n = 0
    while t <= fim:
        forcar = cheia_em <= t < cheia_em + timedelta(minutes=a.intervalo_min)
        nivel = rio.passo(t, a.intervalo_min, forcar)
        enviar(a.url, {
            "sensor_id": a.sensor,
            "nivel_cm": nivel,
            "distancia_cm": round(292 - nivel, 1),
            "rssi": random.randint(-80, -55),
            "timestamp": t.strftime("%Y-%m-%dT%H:%M:%SZ"),
        }, a.chave)
        n += 1
        t += timedelta(minutes=a.intervalo_min)
    print(f"{n} leituras enviadas para {a.sensor}")


if __name__ == "__main__":
    main()
