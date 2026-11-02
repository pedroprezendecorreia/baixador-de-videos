# Baixador de Vídeos

Programa para Windows que baixa **todos os vídeos** de um canal, de uma aba do canal (`/videos`, `/shorts`, `/streams`), de uma playlist ou um vídeo só do YouTube, e salva numa pasta escolhida.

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

## Como funciona

Igual ao Music Tag Player: usa o [yt-dlp](https://github.com/yt-dlp/yt-dlp), baixado na primeira vez e atualizado a cada 3 dias, e o próprio programa serve de "JavaScript runtime" que o YouTube exige (`--js-runtimes node:<o .exe>` com `ELECTRON_RUN_AS_NODE`). Para juntar imagem e som em MP4 (e para o MP3) ele também baixa o ffmpeg na primeira vez (~90 MB). Tudo fica em `%APPDATA%\Baixador de Vídeos\bin`.

| Pasta | O que tem |
| --- | --- |
| `src/main/ytdlp.cjs` | Links, argumentos do yt-dlp e leitura do que ele imprime |
| `src/main/tools.cjs` | Baixa e atualiza yt-dlp e ffmpeg |
| `src/main/job.cjs` | Uma rodada: preparar, listar, baixar, parar, tentar de novo |
| `src/main/main.cjs` | Janela, pasta, barra de tarefas, autoteste |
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
