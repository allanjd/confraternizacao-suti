# Confraternização da Equipe SUTI — Controle de Convidados e Vagas

Aplicação web completa, responsiva e pronta para uso para gerenciar a lista de convidados, controle dinâmico de vagas (35 vagas totais / 28 colaboradores prioritários SUTI), geração de **Pix Copia e Cola + QR Code (padrão BR Code / Banco Central)** e gestão pelo organizador.

## Funcionalidades Implementadas

### 1. Regras de Negócio — Capacidade, Prioridade e Vagas
- **Capacidade máxima total:** `35` vagas rigorosamente travadas.
- **28 colaboradores prioritários e isentos:** lista pré-cadastrada e editável; cada colaborador ocupa `1` vaga quando confirma `"Vou"` ou mantém `1` vaga reservada enquanto está `"Sem resposta"`.
- **Reserva inicial:** 28 vagas reservadas para colaboradores e **7 vagas imediatas** para acompanhantes.
- **Liberação dinâmica de vagas:** cada colaborador que registrar `"Não vou"` libera automaticamente `+1` vaga disponível para acompanhante pago.
- **Acompanhantes (`R$ 45,00`, máx. 1 por colaborador):**
  - Ao subir o comprovante de pagamento com vaga disponível, a vaga do acompanhante é **confirmada e bloqueada imediatamente** (consumindo 1 vaga para evitar concorrência).
  - **Somente o organizador** pode cancelar uma vaga já bloqueada — ao cancelar, `+1` vaga retorna imediatamente para a disponibilidade geral e o colaborador recebe um e-mail informando o cancelamento e o motivo.
  - Caso todas as 35 vagas já estejam ocupadas/reservadas ao enviar o comprovante, o acompanhante entra automaticamente na **`"Fila de Espera"`**.
- **Trava de capacidade máxima:** bloqueia confirmação de acompanhantes (e reativação de desistentes) quando `35 - confirmados - semResposta - acompanhantesConfirmados === 0`.

### 2. Painel de Resumo (Dashboard) em Tempo Real
- **Visão do Colaborador (simplificada):** exibe apenas 3 indicadores essenciais — **Pessoas Confirmadas**, **Faltam Responder** e **Vagas Livres p/ Acompanhantes**.
- **Visão do Organizador (completa após PIN/senha):** exibe os 6 cartões gerenciais (`Capacidade Total`, `Colaboradores Confirmados`, `Desistências`, `Sem Resposta`, `Acompanhantes Pagos`, `Vagas Livres p/ Acompanhantes`) + barra visual de distribuição das 35 vagas.

### 3. Área do Colaborador
- Validação estrita do e-mail institucional contra a lista oficial dos 28 colaboradores (com suporte a código **OTP por e-mail** via Google Apps Script).
- **Atualização automática em tempo real:** todos os campos salvam automaticamente sem necessidade de botão "Salvar".
- **Botão "Finalizar Resposta":** valida presença/comprovante e **trava definitivamente a resposta** — após finalizar, o colaborador não consegue mais editar e é orientado a entrar em contato com a organização para qualquer alteração.
- **Notificações por e-mail:** envio automático via Google Apps Script (`MailApp`) na confirmação de vaga e no cancelamento pelo organizador (e link `mailto:` pré-preenchido em Modo Local).

### 4. Pix Copia e Cola (Padrão EMV / Banco Central) + QR Code
- Configurável no Modo Organizador: **Chave Pix**, **Nome do Recebedor** (normalizado sem acentos, máx. 25 caracteres) e **Cidade** (normalizada sem acentos, máx. 15 caracteres, padrão `CUIABA`).
- Geração automática de payload BR Code válido com valor fixo `45.00`, identificador curto único por colaborador (`FESTA01` até `FESTA28`), cálculo exato de **CRC16-CCITT (`0x1021`)**, **QR Code SVG** e botão **"Copiar Código Pix"**.

### 5. Modo Organizador (PIN/senha padrão: `1234`)
- Tabela completa dos 28 colaboradores com busca, indicador de `Finalizado`, filtros por status (`Vou`, `Não vou`, `Sem resposta`, `Aguardando Compr.`, `Confirmados`, `Fila de Espera`, `Cancelados`) e visualização de comprovantes em modal.
- **Cancelar Vaga** (com motivo opcional + disparo de e-mail ao colaborador) e **Confirmar Vaga** (para promover da fila de espera), além de opção para reabrir edição de um colaborador finalizado.
- Editor direto dos 28 colaboradores (nome e e-mail institucional) + **importação rápida em lote** colada do Excel/CSV.
- Exportação **CSV** (UTF-8 BOM compatível com Excel pt-BR), exportação/importação **JSON** com validação de capacidade, e integração pronta com **Google Apps Script + Google Sheets/Drive**.

---

## Como Usar e Publicar

### Opção A — GitHub Pages (Pronto para compartilhar o link)
O repositório inclui o workflow `.github/workflows/pages.yml` que executa os testes automatizados e publica a aplicação automaticamente no GitHub Pages:
- URL publicada: `https://allanjd.github.io/confraternizacao-suti/`

### Opção B — Compartilhamento em Tempo Real com Google Sheets, Google Drive e OTP por E-mail
Para que todos os 28 colaboradores compartilhem o mesmo banco de dados em tempo real (com trava atômica via `LockService`, salvamento de comprovantes no Google Drive e envio real de código OTP por e-mail):
1. Crie uma planilha nova no [Google Sheets](https://sheets.google.com).
2. Abra **Extensões → Apps Script** e substitua o conteúdo pelo arquivo [`backend/Code.gs`](./backend/Code.gs).
3. Clique em **Implantar → Nova implantação → App da Web**:
   - **Executar como:** Eu (organizador)
   - **Quem tem acesso:** Qualquer pessoa
4. Autorize as permissões (Planilhas, Drive e envio de e-mail) e copie a URL `https://script.google.com/macros/s/.../exec`.
5. No site publicado, abra o **Modo Organizador** (PIN `1234`) → **Pix & Configurações**, cole a URL do Web App e clique em **Salvar Integração**.

### Opção C — Arquivo Único Portátil (Offline / Intranet)
O arquivo [`standalone/confraternizacao-suti.html`](./standalone/confraternizacao-suti.html) contém toda a aplicação em um único arquivo HTML autossuficiente. Para regenerá-lo após edições:

```bash
npm run build:single
```

## Testes Automatizados

Requer Node.js 20+:

```bash
npm test
```

Os testes cobrem:
- Invariantes de capacidade (35 vagas / 28 colaboradores / 7 vagas iniciais / liberação dinâmica por desistência / fila de espera / bloqueio de confirmação quando lotado);
- Validação estrita de e-mail institucional, comprovante obrigatório e importação JSON;
- Geração de Pix BR Code EMV, normalização de caracteres, TxID `FESTA01`..`FESTA28` e vetor oficial CRC16-CCITT (`0x1021`);
- Codificação de QR Code ISO/IEC 18004 e exportação CSV UTF-8 BOM.
