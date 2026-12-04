# Contrato da API

Esse é o "acordo" entre as três partes. Quando o servidor oficial chegar, basta ele
responder nesse formato (ou ajustar `site/config.js` e `site/api.js`).

Todas as datas são ISO 8601 em UTC (ex.: `2026-11-17T12:00:00Z`). Níveis em **centímetros**.

## `POST /api/leituras` — o ESP envia uma leitura

Cabeçalho opcional: `X-API-Key: <chave>` (se o servidor exigir).

```json
{
  "sensor_id": "rio-01",
  "nivel_cm": 182.4,
  "distancia_cm": 117.6,
  "rssi": -67,
  "timestamp": "2026-11-17T12:00:00Z"
}
```

`sensor_id` e `nivel_cm` são obrigatórios. Sem `timestamp`, o servidor usa a hora em que recebeu.
Resposta: `201 Created` com `{"ok": true, "id": 123, "status": "normal"}`.

## `GET /api/sensores` — lista de pontos de medição com a última leitura

```json
[
  {
    "sensor_id": "rio-01",
    "nome": "Rio Exemplo - Ponte Central",
    "limiares": { "atencao": 162, "alerta": 195, "emergencia": 227 },
    "ultima_leitura": { "nivel_cm": 182.4, "timestamp": "2026-11-17T12:00:00Z" },
    "status": "normal"
  }
]
```

`status` é um de: `normal`, `atencao`, `alerta`, `emergencia`, `sem_dados`.

## `GET /api/leituras?sensor_id=rio-01&desde=...&ate=...&limite=5000`

Histórico em ordem cronológica:

```json
[ { "nivel_cm": 182.4, "timestamp": "2026-11-17T12:00:00Z" } ]
```

## `GET /api/alertas?sensor_id=rio-01&limite=50`

Alertas gerados quando o nível **muda de faixa** (ex.: normal → alerta), do mais novo para o mais antigo:

```json
[
  {
    "id": 7, "sensor_id": "rio-01", "nivel": "alerta",
    "nivel_cm": 305.2, "mensagem": "Nível subiu para ALERTA (305 cm)",
    "timestamp": "2026-11-17T09:30:00Z"
  }
]
```

## `PUT /api/sensores/{sensor_id}` — cadastrar/ajustar nome e limiares (opcional)

```json
{ "nome": "Rio Exemplo - Ponte Central", "limiares": { "atencao": 162, "alerta": 195, "emergencia": 227 } }
```

