#!/usr/bin/env bash
# Implanta o Monitor de Rios no servidor da disciplina (rode NO SERVIDOR, como seu usuário).
#
#   1) No seu computador, dentro da pasta onde está "monitor-rios":
#        scp -P PORTA_SSH -r monitor-rios USUARIO@IP_DA_VM:~/
#   2) Entre no servidor:
#        ssh -p PORTA_SSH USUARIO@IP_DA_VM
#   3) No servidor:
#        cd ~/monitor-rios && bash implantar.sh            # porta padrão 8000
#        PORTA=8080 bash implantar.sh                      # se o professor indicar outra porta
#
# O script não precisa de root. Ele gera uma chave de API (para só o seu ESP conseguir
# enviar leituras), sobe o servidor em segundo plano e configura para voltar após reboot.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PORTA="${PORTA:-8000}"
ENV_FILE="$HOME/.monitor-rios.env"

command -v python3 >/dev/null || { echo "ERRO: python3 não encontrado no servidor."; exit 1; }
echo "Python: $(python3 --version)"

# Chave de API: criada uma vez e reaproveitada
if [ ! -f "$ENV_FILE" ]; then
  echo "API_KEY=$(python3 -c 'import secrets;print(secrets.token_urlsafe(18))')" > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
fi
sed -i "/^PORTA=/d;/^DB=/d" "$ENV_FILE"
echo "PORTA=$PORTA" >> "$ENV_FILE"
echo "DB=$DIR/servidor/dados.db" >> "$ENV_FILE"
# shellcheck disable=SC1090
source "$ENV_FILE"

INICIAR="$DIR/iniciar.sh"
cat > "$INICIAR" <<EOF
#!/usr/bin/env bash
set -a; source "$ENV_FILE"; set +a
pkill -f "$DIR/servidor/servidor.py" 2>/dev/null || true
cd "$DIR/servidor"
setsid nohup python3 "$DIR/servidor/servidor.py" >> "$DIR/servidor.log" 2>&1 < /dev/null &
EOF
chmod +x "$INICIAR"

# Preferência: systemd de usuário. Se não houver, usa nohup + crontab @reboot.
# systemd de usuário só sobrevive ao logout com "linger" (normalmente exige sudo)
TEM_LINGER=no
if systemctl --user status >/dev/null 2>&1; then
  loginctl enable-linger "$USER" 2>/dev/null || true
  [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" = "yes" ] && TEM_LINGER=yes
fi

if [ "$TEM_LINGER" = yes ]; then
  mkdir -p "$HOME/.config/systemd/user"
  cat > "$HOME/.config/systemd/user/monitor-rios.service" <<EOF
[Unit]
Description=Monitor de Nivel dos Rios
[Service]
EnvironmentFile=$ENV_FILE
WorkingDirectory=$DIR/servidor
ExecStart=$(command -v python3) $DIR/servidor/servidor.py
Restart=always
[Install]
WantedBy=default.target
EOF
  pkill -f "$DIR/servidor/servidor.py" 2>/dev/null || true
  systemctl --user daemon-reload
  systemctl --user enable --now monitor-rios.service
  echo "Rodando via systemd --user (logs: journalctl --user -u monitor-rios -f)"
else
  # Sem linger: desliga o serviço systemd (se existir) e usa cron, que roda mesmo deslogado.
  systemctl --user disable --now monitor-rios.service >/dev/null 2>&1 || true
  "$INICIAR"
  VIGIA="*/5 * * * * pgrep -f $DIR/servidor/servidor.py >/dev/null || $INICIAR"
  ( crontab -l 2>/dev/null | grep -v "$INICIAR"; echo "@reboot $INICIAR"; echo "$VIGIA" ) | crontab - 2>/dev/null \
    || echo "(aviso: crontab indisponível; após reboot rode $INICIAR)"
  echo "Rodando via nohup + cron (reinicia sozinho em até 5 min; logs: tail -f $DIR/servidor.log)"
fi

sleep 2
echo
if curl -fsS "http://127.0.0.1:$PORTA/api/sensores" >/dev/null 2>&1 || \
   python3 -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:$PORTA/api/sensores')" 2>/dev/null; then
  echo "OK: API respondendo em http://127.0.0.1:$PORTA"
else
  echo "ERRO: a API não respondeu. Veja os logs acima."; exit 1
fi

echo
echo "== Diagnóstico: o site https://nivelada.inpe.ceesp.ufsm.br aponta para qual porta? =="
(ss -tlnp 2>/dev/null || netstat -tlnp 2>/dev/null) | grep -E 'LISTEN' || true
for f in /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf /etc/apache2/sites-enabled/*; do
  [ -r "$f" ] && grep -HnE 'proxy_pass|server_name|ProxyPass|DocumentRoot|root ' "$f" 2>/dev/null || true
done
echo
echo "Se o site público não abrir o painel, mande essa saída para o Claude (ou pergunte ao"
echo "professor qual porta interna o endereço https publica) e rode de novo com PORTA=<porta>."
echo
echo "== Cole esta chave no firmware (API_KEY) =="
echo "$API_KEY"
