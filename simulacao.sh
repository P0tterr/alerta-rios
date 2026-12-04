#!/usr/bin/env bash
# Liga/desliga a simulação do ESP32 (1 leitura a cada 10 min, ~50 cm).
#   bash simulacao.sh ligar      -> preenche desde 04:00 e começa a enviar a cada 10 min
#   bash simulacao.sh desligar   -> para de vez (use quando o ESP real voltar)
#   bash simulacao.sh status     -> mostra se está rodando e os últimos envios
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
SVC="$HOME/.config/systemd/user/simulador-50cm.service"

case "${1:-}" in
  ligar)
    python3 "$DIR/servidor/simular_50cm.py" preencher --desde "${2:-04:00}"
    mkdir -p "$(dirname "$SVC")"
    cat > "$SVC" <<UNIT
[Unit]
Description=Simulador ESP32 (50 cm a cada 10 min)
After=monitor-rios.service
[Service]
ExecStart=$(command -v python3) -u $DIR/servidor/simular_50cm.py continuo
Restart=always
RestartSec=30
[Install]
WantedBy=default.target
UNIT
    systemctl --user daemon-reload
    systemctl --user enable --now simulador-50cm.service
    echo "Simulação LIGADA. Continua rodando mesmo depois de fechar o SSH."
    ;;
  desligar)
    systemctl --user disable --now simulador-50cm.service 2>/dev/null || true
    rm -f "$SVC"; systemctl --user daemon-reload
    echo "Simulação DESLIGADA."
    ;;
  status)
    systemctl --user is-active simulador-50cm.service || true
    journalctl --user -u simulador-50cm -n 5 --no-pager 2>/dev/null || true
    ;;
  *) echo "Uso: bash simulacao.sh ligar|desligar|status"; exit 1 ;;
esac
