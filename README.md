# Baixador de Vídeos

Programa para Windows que baixa **todos os vídeos** de um canal, de uma aba do canal (`/videos`, `/shorts`, `/streams`), de uma playlist ou um vídeo só do YouTube, de posts e reels do Instagram e das suas **coleções salvas do Instagram**, e salva numa pasta escolhida. O Claude e o Codex também podem usar o programa (MCP).

## Como usar

1. Instale com o `Baixador-de-Videos-Setup-<versão>.exe` (página **Releases** deste repositório).
2. Cole os links, um por linha. Exemplos:
   - `https://www.youtube.com/@DesignFromHuman/shorts`
   - `https://www.youtube.com/@DesignFromHuman/videos`
   - `https://www.youtube.com/playlist?list=PLJRXIx8DeooZNpJwVcUCBqSAVlNE7MB-b`
3. Escolha a pasta e o formato (MP4 na melhor qualidade, até 1080p, até 720p, ou só o áudio em MP3).
4. Clique em **Baixar tudo**.

O programa mostra o que está fazendo o tempo todo: quantos vídeos encontrou, qual está baixando, a porcentagem de cada um e do total, velocidade, tempo restante, e no fim um resumo com o que deu certo e o que falhou (com o motivo em português). A barra de tarefas do Windows também mostra o progresso.

- Cada canal ou playlist vai para uma subpasta própria (pode desligar).
- Vídeos que já estão na pasta são pulados, então dá para rodar de novo no mesmo canal para pegar só os novos.
- **Parar** interrompe; depois **Continuar de onde parou** termina o resto.
- Os arquivos ficam com o nome `Título do vídeo [id].mp4`.

## Instagram e YouTube conectados (opcional)

Para entrar, o programa abre o Chrome ou o Edge do computador numa janela separada (perfil próprio, sem seus favoritos nem outras contas); quando você termina de entrar, ele copia a sessão para o programa e fecha o navegador. A senha não passa pelo programa. As contas e servem **só para listar**: as coleções salvas do Instagram e playlists privadas do YouTube. Os arquivos nunca são baixados com a conta: os posts das coleções vêm direto dos servidores de arquivos do Instagram (4 ao mesmo tempo), pelos endereços que a lista já traz, e os vídeos do YouTube pelo link público. Um post com um vídeo só vira um arquivo (com um `.txt` da legenda ao lado); fotos e carrosséis (várias páginas, de foto ou vídeo) viram uma pasta própria, `Título [código]`, com `01.jpg`, `02.mp4`… e `legenda.txt`.

Posts de foto e de perfis privados que versões antes da 1.2 pularam não são buscados de novo: numa coleção, os que ficam entre vídeos já baixados contam como "já tinham passado". Os salvos depois e os que o download ainda não alcançou são baixados.

Antes de baixar, o programa estima o espaço que a lista vai ocupar (pela duração de cada vídeo e pelo número de fotos, ajustando pelo que já baixou) e pergunta se quer continuar quando passa do espaço livre. "Começar do zero" manda os arquivos da lista para a Lixeira, esquece o histórico dela e baixa tudo de novo.

## Histórico

Tudo o que foi baixado fica em `%APPDATA%\Baixador de Vídeos\historico.jsonl`. Com "Pular o que já baixei antes" ligado, nada do histórico é baixado de novo, mesmo que o arquivo tenha saído da pasta.

## Usar com IA (MCP)

Com o programa aberto há um servidor MCP em `http://127.0.0.1:47890/mcp` (só este computador acessa). Ferramentas: `listar_videos`, `baixar`, `status`, `parar`, `instagram_colecoes`, `instagram_baixar_colecao`, `historico`.

A forma mais simples é usar o próprio programa como ponte, que o abre sozinho se estiver fechado:

```bash
claude mcp add --scope user baixador -- "<pasta onde o programa foi instalado>\BaixadorDeVideos.exe" --mcp
```

A janela **Usar com IA** mostra esse comando com o caminho certo, o JSON do Claude Desktop e o trecho do `config.toml` do Codex.

## Como funciona

Igual ao Music Tag Player: usa o [yt-dlp](https://github.com/yt-dlp/yt-dlp), baixado na primeira vez e atualizado a cada 3 dias, e o próprio programa serve de "JavaScript runtime" que o YouTube exige (`--js-runtimes node:<o .exe>` com `ELECTRON_RUN_AS_NODE`). Para juntar imagem e som em MP4 (e para o MP3) ele também baixa o ffmpeg na primeira vez (~90 MB). Tudo fica em `%APPDATA%\Baixador de Vídeos\bin`.

| Pasta | O que tem |
| --- | --- |
| `src/main/ytdlp.cjs` | Links, argumentos do yt-dlp e leitura do que ele imprime |
| `src/main/tools.cjs` | Baixa e atualiza yt-dlp e ffmpeg |
| `src/main/job.cjs` | Uma rodada: preparar, listar, baixar, parar, tentar de novo |
| `src/main/history.cjs` | Histórico do que já foi baixado |
| `src/main/instagram.cjs` | Lê as coleções salvas do Instagram (a lista de posts e os endereços dos arquivos) |
| `src/main/direct.cjs` | Baixa arquivos direto do servidor de arquivos, vários ao mesmo tempo |
| `src/main/accounts.cjs` | Login do Instagram e do YouTube em sessões do programa |
| `src/main/mcp.cjs` | Servidor MCP local para Claude e Codex |
| `src/mcp/bridge.cjs` | Ponte stdio usada por `BaixadorDeVideos.exe --mcp` |
| `src/main/main.cjs` | Janela, fila de pedidos, contas, MCP, barra de tarefas, autoteste |
| `src/renderer/` | A tela (HTML/CSS/JS, desenho no Claude Design) |

## Desenvolvimento

```bash
npm ci
npm start            # abre o programa
npm test             # testes
npm run dist         # gera o instalador em release/
```

Teste com o yt-dlp de verdade sem precisar do YouTube (vídeos servidos localmente):

```bash
cd tests/fixtures && python -m http.server 8766 &
BAIXADOR_TEST_YTDLP=/caminho/yt-dlp BAIXADOR_TEST_SITE=http://127.0.0.1:8766 npm test
```

A cada push o GitHub Actions gera o instalador numa máquina Windows, instala, e roda o programa instalado de verdade (`scripts/selftest.cjs`): vídeos locais, MP3 e 2 vídeos de cada link do YouTube acima, com capturas de tela de cada etapa. Quando a versão do `package.json` muda, o push na `main` publica o instalador em Releases. O teste com o YouTube de verdade costuma ser barrado na máquina do GitHub ("confirme que não é um robô", por ser IP de datacenter); por isso ele não bloqueia a publicação.
