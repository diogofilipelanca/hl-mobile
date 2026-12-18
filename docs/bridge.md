# Protocolo do bridge HL Mobile (WebSocket <-> UDP)

O motor Xash3D dentro do WebAssembly não tem rede própria: cada chamada de
`socket/sendto/recvfrom` é delegada para JavaScript (`engine/net/net.js` +
`js/relay.js`). O **bridge** (`tools/bridge.py`, também embutido no `serve.py`)
é o programa que transforma esses pedidos em UDP real.

```
browser (WASM)  --WebSocket-->  bridge  --UDP-->  servidor Half-Life
       ^                        (127.0.0.1         (LAN ou internet)
       |                         ou wss://...)
   quadros binários
```

## Porquê 127.0.0.1 funciona mesmo em páginas https

Os browsers consideram `ws://127.0.0.1` um endereço fidedigno (*trustworthy*),
por isso uma página servida por HTTPS — como o GitHub Pages — pode abrir uma
WebSocket para um bridge no mesmo aparelho sem erros de *mixed content*. É o
que torna o multijogador utilizável sem certificado nem alojamento extra:
corre-se o bridge no telemóvel (Termux) ou no PC, e já está. O Chrome pode
pedir uma permissão «aceder à rede local» na primeira ligação — permite-se.

## Quadro de datagramas (frame binário)

Todos os quadros binários, nos dois sentidos:

| bytes | conteúdo                          |
|-------|-----------------------------------|
| 0     | versão = `1`                      |
| 1     | família = `1` (IPv4)              |
| 2–5   | endereço IPv4 (host order, 4 octetos) |
| 6–7   | porto, big-endian                 |
| 8–    | payload do datagrama UDP          |

- Cliente → bridge: o endereço de **destino** do datagrama.
- Bridge → cliente: o endereço de **origem** de quem respondeu
  (o motor precisa de ver o IP real do servidor).

Exceções tratadas pelo bridge:
- destino `0.0.0.0` ou porto `0` → ignorado em silêncio
  (placeholder do motor para multicast IPv6);
- payload vazio → ignorado;
- destino `255.255.255.255` → enviado com `SO_BROADCAST` (varrimento LAN);
- > 3000 datagramas/s por sessão → excedente descartado (UDP-like).

## Controlo (quadros de texto JSON)

| pedido                        | resposta                                                  |
|-------------------------------|-----------------------------------------------------------|
| `{"op":"ping","t":<x>}`       | `{"op":"pong","t":<x>}`                                   |
| `{"op":"info"}`               | `{"op":"info","bridge":"hlbridge","version":"…","udp_port":N,"sid":"…"}` |
| `{"op":"close"}`              | (encerra a sessão e destrói a stickiness)                 |
| JSON inválido/op desconhecido | `{"op":"error","msg":"…"}`                                |

Ping de controlo WebSocket (opcode 0x9) recebe pong (0xA) normalmente.

## Stickiness de sessão (`?sid=`)

Cada página abre a WebSocket com `?sid=<id>` (gerado e guardado em
`sessionStorage`). A cada sid corresponde um socket UDP privado:

- vários jogadores podem usar o mesmo bridge sem se confundirem;
- se a página recarregar e reconectar com o mesmo sid dentro de 180 s, o
  MESMO socket é reaproveitado — o servidor de jogo nunca vê o endereço do
  cliente mudar a meio da partida;
- durante a recolha, o socket continua a ouvir (os pacotes que chegam sem
  ninguém ligado perdem-se, como UDP merece);
- `{"op":"close"}` destrói imediatamente.

## Alojar um bridge público

Para jogar pela internet com amigos, basta um bridge acessível por `wss://`
(o `s` é obrigatório em páginas https):

```sh
docker build -t hlbridge tools/          # na raíz do repositório
docker run -d --name hlbridge -p 8090:8090 hlbridge
```

E pôr o bridge atrás de TLS — nginx/caddy/traefik ou um túnel cloudflared:

```sh
cloudflared tunnel --url http://localhost:8090   # dá um wss:// à borla
```

Depois é só partilhar `wss://o.teu.host/relay` — cada jogador cola o endereço
no campo *Bridge* do painel de multijogador.

## Formato da lista pública

O painel usa a lista HTTP da comunidade FWGS
(`https://xash.su/server-list/v1/servers/<gamedir>`) — a mesma que o motor
traz como *masterstatic* por omissão:

```
# valve server list
ip 51.91.249.12:27017     <- servidor Xash (protocolo 49)
gs 104.239.127.57:27015   <- servidor GoldSrc/Steam (protocolo 48)
```

Comentários com `#` ou `//`; entradas IPv6 são ignoradas pelo bridge.
