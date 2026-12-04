# Como gravar o firmware no ESP32 (Arduino IDE, Windows)

## 1. Preparar a Arduino IDE (só na primeira vez)
1. Instale a Arduino IDE 2 (arduino.cc/en/software).
2. **Arquivo > Preferências**, em "URLs adicionais para gerenciadores de placas", cole:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
3. **Ferramentas > Placa > Gerenciador de placas**, procure **esp32** (da Espressif Systems) e clique em Instalar.
4. Se o Windows não reconhecer a placa ao ligar o cabo USB, instale o driver do chip USB da sua placa:
   CP210x (Silicon Labs) ou CH340 (WCH). Ele aparece escrito perto do conector USB.
   Use um cabo USB **de dados** (alguns cabos só carregam).

## 2. Abrir e configurar o programa
1. Abra `esp32_servidor_professor.ino` (a pasta precisa ter o mesmo nome do arquivo, como já está).
2. No bloco **CONFIGURE AQUI**, preencha:
   - `WIFI_SSID` e `WIFI_SENHA`
   - `LOGIN_URL` e `ENVIO_URL` do servidor do professor
   - `LOGIN_USUARIO` e `LOGIN_SENHA`
   - `FORMATO_LOGIN`, `MODO_AUTH`, `CAMPO_TOKEN` conforme o servidor
   - `ALTURA_SENSOR_CM`: distância do sensor até o zero do rio
3. Se o professor pedir outros nomes de campos nos dados, ajuste a função `montarJsonLeitura()`.

Não envie para ninguém (nem para o repositório) a cópia com a sua senha preenchida.

## 3. Gravar
1. Ligue o ESP32 no USB.
2. **Ferramentas > Placa > esp32 > ESP32 Dev Module** (ou o modelo exato da sua placa).
3. **Ferramentas > Porta**: escolha a porta COM que apareceu (ex.: COM3). Se não souber qual, olhe no
   Gerenciador de Dispositivos do Windows em "Portas (COM e LPT)".
4. Clique em **Carregar** (seta para a direita).
5. Se aparecer `Connecting....____` e der erro, segure o botão **BOOT** da placa enquanto aparece
   "Connecting" e solte quando começar a gravar.

## 4. Conferir se está funcionando
1. **Ferramentas > Monitor Serial**, velocidade **115200**.
2. Aperte o botão **EN/RST** da placa. Você deve ver:
   - `Conectando em ... ok` e o IP
   - `LOGIN ... -> 200` e `Login feito.`
   - `Distância: ... | Nível: ...`
   - `POST {...} -> 200` (ou 201)

### Se der erro
| Mensagem | O que fazer |
|---|---|
| `Conectando ... falhou` | Confira nome/senha do Wi-Fi. O ESP32 só usa rede 2,4 GHz. |
| `LOGIN ... -> 401` ou `Usuário ou senha recusados` | Usuário/senha errados, ou nomes dos campos (`CAMPO_USUARIO`, `CAMPO_SENHA`) diferentes do que o servidor espera. |
| `LOGIN ... -> 404` | `LOGIN_URL` errado. |
| `Login respondeu, mas sem o campo "token"` | Veja a resposta impressa logo acima e coloque em `CAMPO_TOKEN` o nome certo (ex.: `access_token`). Se não houver token nenhum, troque `MODO_AUTH` para `AUTH_COOKIE`. |
| `POST ... -> 400` ou `422` | O servidor não gostou do formato dos dados: ajuste `montarJsonLeitura()`. |
| `Leitura inválida (sem eco)` | Confira os fios do sensor e o divisor de tensão no ECHO. |
| `Erro de conexão` | Endereço errado ou servidor fora do ar. Teste a URL no navegador do celular na mesma rede. |
