# 🌊 Alerta Rios

**Monitoramento do nível de rios em tempo real, com alertas de cheia e previsão para as próximas 6 horas.**

Um sensor ultrassônico preso numa ponte mede a distância até a água. Um ESP32 transforma isso em nível do rio e envia para um servidor. Um site mostra o nível atual, o histórico, os alertas e uma previsão de quando o rio deve passar de cada cota.

Projeto Integrador · UFSM

![Painel do Alerta Rios no computador](docs/capturas/desktop.png)

<p align="center">
  <img src="docs/capturas/celular.png" alt="Painel no celular" width="300">
  &nbsp;&nbsp;
  <img src="docs/capturas/modo-escuro.png" alt="Painel no modo escuro" width="520">
</p>

## O que o painel mostra

- **Nível atual** com a faixa de risco em cor: normal, atenção, alerta ou emergência
- **Ritmo** da última hora ("subindo 7,4 cm por hora") e quanto falta para a próxima cota
- **Previsão para as próximas 6 h**, com faixa provável, e o horário em que o rio deve cruzar uma cota
- **Resumo do período** (24 h, 7 dias ou 30 dias): mínimo, máximo, média e tempo acima do alerta
- **Gráfico** do histórico com as cotas desenhadas e a previsão no fim
- **Lista de alertas**: cada vez que o rio mudou de faixa
- Desenho animado do rio sob a ponte, **modo claro/escuro**, versão para celular e **exportação em CSV**
- Atualiza sozinho poucos segundos depois que chega uma leitura nova

## Arquitetura

```
 ┌──────────────┐  HTTP POST JSON   ┌──────────────────┐  HTTP GET JSON  ┌──────────────┐
 │ ESP32        │ ────────────────▶ │  Servidor Python │ ◀────────────── │  Site        │
 │ + sensor     │  /api/leituras    │  API + SQLite    │  /api/...       │  HTML/CSS/JS │
 │ ultrassônico │                   │  (serve o site)  │                 │  + Chart.js  │
 └──────────────┘                   └──────────────────┘                 └──────────────┘
```

| Parte | Tecnologia | Detalhes |
|---|---|---|
| **Firmware** | ESP32 + JSN-SR04T (ou HC-SR04) | Mede 7 vezes, usa a mediana e envia `nivel_cm = ALTURA_SENSOR_CM - distância` |
| **Servidor** | Python 3, só biblioteca padrão (`http.server` + `sqlite3`) | Guarda as leituras, gera alertas quando o rio muda de faixa (com histerese de 5 cm) e serve o site |
| **Site** | HTML, CSS e JavaScript puro + [Chart.js](https://www.chartjs.org/) | Calcula as análises e a previsão no navegador |

### Como a previsão funciona

O site ajusta uma reta (regressão linear) nas leituras das últimas 3 horas para achar a velocidade do rio em cm/h. Depois projeta 6 horas para frente com **tendência amortecida**: a velocidade perde força com o tempo, porque um rio não sobe nem desce em linha reta para sempre. A faixa provável (95%) soma o ruído das leituras, a incerteza da velocidade e 2 cm por hora de antecedência. O código está em [`site/app.js`](site/app.js), na função `prever()`.

## Estrutura de pastas

```
alerta-rios/
├── firmware/
│   ├── esp32_nivel_rio/            # ESP32 que envia para o servidor deste projeto (chave de API)
│   └── esp32_servidor_professor/   # variante que faz login no servidor da disciplina
│       └── COMO_GRAVAR.md          # passo a passo para gravar o ESP32 na Arduino IDE
├── servidor/
│   ├── servidor.py                 # API + banco SQLite + serve a pasta site/
│   ├── simulador.py                # finge ser o ESP32 e gera dias de leituras
│   └── simular_50cm.py             # simulação contínua usada enquanto o sensor real estava fora
├── site/
│   ├── index.html, style.css
│   ├── app.js                      # análises, previsão, gráfico e desenho do rio
│   ├── api.js                      # chamadas à API
│   └── config.js                   # endereço da API, cotas de tempo, altura máxima do rio
├── docs/
│   ├── API.md                      # contrato completo da API
│   └── capturas/                   # imagens deste README
├── implantar.sh                    # sobe o servidor numa VM Linux (sem root)
└── simulacao.sh                    # liga/desliga a simulação na VM
```

## Como rodar no seu computador

Precisa só do **Python 3.8+**. Nada para instalar.

```bash
cd servidor
python3 servidor.py                 # API e site em http://localhost:8000
```

Em outro terminal, gere uma semana de dados falsos para ver o painel funcionando:

```bash
cd servidor
python3 simulador.py --url http://127.0.0.1:8000 --dias 7
python3 simulador.py --url http://127.0.0.1:8000 --ao-vivo   # 1 leitura a cada 5 s
```

Abra http://localhost:8000 no navegador.

Variáveis de ambiente do servidor:

| Variável | Padrão | Para que serve |
|---|---|---|
| `PORTA` | `8000` | Porta HTTP |
| `API_KEY` | vazio | Se preenchida, o `POST /api/leituras` exige o cabeçalho `X-API-Key` |
| `DB` | `servidor/dados.db` | Caminho do banco SQLite |

## Como implantar numa VM

1. Copie a pasta para o servidor:
   ```bash
   scp -P PORTA_SSH -r alerta-rios USUARIO@IP_DA_VM:~/
   ```
2. Entre no servidor e rode o script de implantação:
   ```bash
   ssh -p PORTA_SSH USUARIO@IP_DA_VM
   cd ~/alerta-rios && bash implantar.sh          # ou: PORTA=8080 bash implantar.sh
   ```
   O script não precisa de root. Ele gera uma **chave de API** (guardada em `~/.monitor-rios.env`), sobe o servidor em segundo plano com `systemd --user` ou `cron`, e faz ele voltar sozinho depois de um reboot.
3. Copie a chave que o script mostra para `API_KEY` no firmware.

O site usa o mesmo endereço da API (`API_BASE: ""` em `site/config.js`), então não precisa mudar nada nele.

## Como gravar o ESP32

Ligações (ESP32 DevKit):

| Sensor | ESP32 |
|---|---|
| VCC | 5V (VIN) |
| GND | GND |
| TRIG | GPIO 25 |
| ECHO | GPIO 26, **com divisor de tensão 1 kΩ + 2 kΩ** (o ECHO sai em 5 V) |

No bloco `CONFIGURE AQUI` do arquivo `.ino`, preencha o Wi-Fi, o endereço do servidor, a `API_KEY` e a `ALTURA_SENSOR_CM` (distância do sensor até o zero do rio). O passo a passo completo, com solução de erros, está em [`firmware/esp32_servidor_professor/COMO_GRAVAR.md`](firmware/esp32_servidor_professor/COMO_GRAVAR.md).

> ⚠️ Não faça commit do firmware com a senha do Wi-Fi, o login ou a chave de API preenchidos.

## API

| Método | Rota | O que faz |
|---|---|---|
| `POST` | `/api/leituras` | O ESP32 envia uma leitura (`sensor_id`, `nivel_cm`, opcionais `distancia_cm`, `rssi`, `timestamp`) |
| `GET` | `/api/sensores` | Lista os pontos de medição com a última leitura e o status |
| `GET` | `/api/leituras?sensor_id=&desde=&ate=&limite=` | Histórico em ordem cronológica |
| `GET` | `/api/alertas?sensor_id=&limite=` | Mudanças de faixa, da mais nova para a mais antiga |
| `PUT` | `/api/sensores/{sensor_id}` | Ajusta o nome e as cotas de um ponto |

Datas em ISO 8601 (UTC) e níveis em centímetros. Exemplos de cada resposta em [`docs/API.md`](docs/API.md).
