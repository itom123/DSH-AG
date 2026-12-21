// Adapt the strings about AG_>'s staged providers. These are
// the dictionary slots in the pinned 0.3.0-rc.1 clients, in upstream order.
// Any byte change or missing translation stops packaging for review.
import { createHash } from 'node:crypto'
import { readFile, writeFile, realpath, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { voiceChoiceClient } from './media-choice.mjs'

const system = text => (process.platform === 'darwin' ? text.replaceAll('Windows', 'macOS') : text)
const locales = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
const messages = {
  input: [
    '内置 SenseVoice 本地听写，可选麦克风和识别语言。',
    'Dictate offline with SenseVoice. Choose a microphone and a language.',
    '内蔵の SenseVoice で音声入力。マイクと言語を選べます。',
    'Dictado local con SenseVoice. Elige el micrófono y el idioma.',
    'Dictée locale avec SenseVoice. Choisissez le micro et la langue.',
    'Offline mit SenseVoice diktieren. Mikrofon und Sprache auswählen.',
    'Локальная диктовка SenseVoice с выбором микрофона и языка.',
    'Ditado local com SenseVoice. Escolha o microfone e o idioma.'
  ],
  output: [
    '默认使用 Windows 已安装的声音在本机朗读回复。',
    'Read replies locally with installed Windows voices by default.',
    '既定では Windows にインストールされた音声で応答を読み上げます。',
    'Por defecto, las respuestas se leen en este equipo con las voces de Windows.',
    'Par défaut, lecture locale avec les voix installées dans Windows.',
    'Standardmäßig lokal mit installierten Windows-Stimmen vorlesen.',
    'По умолчанию ответы озвучиваются локально голосами Windows.',
    'Por predefinição, as respostas são lidas localmente com as vozes do Windows.'
  ],
  local: [
    '识别模型已随应用安装，录音在本机处理。文字会先填入草稿。',
    'The model is included. Audio stays on this computer and the transcript goes into your draft.',
    'モデルは同梱されています。録音は端末で処理され、下書きに挿入されます。',
    'El modelo está incluido. El audio se procesa aquí y el texto se añade al borrador.',
    'Le modèle est inclus. Le son est traité sur cet ordinateur et le texte rejoint le brouillon.',
    'Das Modell ist enthalten. Audio bleibt auf diesem Gerät. Der Text erscheint im Entwurf.',
    'Модель уже установлена. Аудио обрабатывается локально. Текст попадает в черновик.',
    'O modelo está incluído. O áudio é processado localmente e o texto vai para o rascunho.'
  ],
  auto: [
    '自动模式只使用本机识别。只有在列表中手动选择云端识别，录音才会离开这台电脑。',
    'Automatic always stays local. Audio leaves this computer only if you choose cloud recognition in the list.',
    '自動は常に端末内で認識します。録音が外部に送られるのは、一覧でクラウド認識を選んだ場合だけです。',
    'El modo automático siempre es local. El audio solo sale del equipo si eliges la nube en la lista.',
    'Le mode automatique reste toujours local. Le son ne part que si vous choisissez le cloud dans la liste.',
    'Automatik bleibt immer lokal. Audio verlässt das Gerät nur, wenn Sie in der Liste die Cloud wählen.',
    'Автоматический режим всегда локальный. Запись уходит с компьютера, только если выбрать облако в списке.',
    'O modo automático é sempre local. O áudio só sai do computador se escolher a nuvem na lista.'
  ],
  permission: [
    '麦克风未获允许。重新打开语音输入设置再授权，或检查 Windows 麦克风权限。',
    'Microphone access was denied. Reopen Voice input to allow it, or check Windows microphone permissions.',
    '音声入力を開き直すか、Windows のマイク権限を確認してください。',
    'Vuelve a abrir la entrada de voz o comprueba el permiso del micrófono en Windows.',
    'Rouvrez la saisie vocale ou vérifiez les autorisations du micro dans Windows.',
    'Spracheingabe erneut öffnen oder die Mikrofonberechtigungen in Windows prüfen.',
    'Снова откройте ввод голосом или проверьте разрешение на микрофон в Windows.',
    'Reabra a entrada de voz ou verifique a permissão de microfone no Windows.'
  ],
  cloud: [
    '录音会发送给所选云端服务，服务商可能另行收费。DeepSeek 需要单独配置的 API Key，不会使用 AG 的模型密钥。改回本地识别后，新录音只在本机处理。',
    'The selected cloud service receives your recording and may charge you. DeepSeek needs a separately configured API key. Your AG model key is never used. Switch to local recognition to keep new recordings here.',
    '録音は選択したクラウドサービスに送信され、料金がかかる場合があります。DeepSeek には別途設定した API キーが必要です。AG のキーは使いません。ローカル認識に戻すと以降の録音は端末内で処理されます。',
    'El servicio en la nube elegido recibe tu grabación y puede cobrarte. DeepSeek requiere una clave API configurada por separado. No se usa tu clave AG. Vuelve al reconocimiento local para mantener aquí las nuevas grabaciones.',
    'Le service cloud choisi reçoit votre enregistrement et peut le facturer. DeepSeek exige une clé API configurée séparément. La clé AG ne sert pas. Repassez en local pour garder les prochains enregistrements ici.',
    'Der gewählte Cloud-Dienst erhält die Aufnahme und kann Gebühren erheben. DeepSeek benötigt einen separat eingerichteten API-Schlüssel. Der AG-Schlüssel wird nie verwendet. Mit lokaler Erkennung bleiben neue Aufnahmen hier.',
    'Выбранный облачный сервис получает запись и может взимать плату. Для DeepSeek нужен отдельно настроенный API-ключ. Ключ AG не используется. При локальном распознавании новые записи остаются на устройстве.',
    'O serviço na nuvem escolhido recebe a gravação e pode cobrar. A DeepSeek requer uma chave API configurada à parte. A chave AG não é usada. Volte ao reconhecimento local para manter as novas gravações aqui.'
  ],
  // Automatic also shows the cloud provider card and the billing line.
  cloudBilling: [
    '手动选择云端识别后，服务商可能另行收费。「自动」只在本机识别。',
    'Cloud providers may charge separately. Automatic stays local.',
    'クラウド認識は有料の場合があります。自動では端末内で認識します。',
    'La nube puede tener coste adicional. El modo automático es local.',
    'Le cloud peut être facturé en supplément. Le mode automatique reste local.',
    'Cloud-Dienste können extra kosten. Automatik bleibt lokal.',
    'Облачные сервисы могут взимать плату. Автоматический режим работает локально.',
    'A nuvem pode ter custos adicionais. O modo automático é local.'
  ],
  cloudGuide: [
    'DeepSeek 云端识别说明',
    'DeepSeek cloud recognition guide',
    'DeepSeek クラウド認識ガイド',
    'Guía de reconocimiento de DeepSeek',
    'Guide de reconnaissance vocale DeepSeek',
    'Anleitung zur DeepSeek-Spracherkennung',
    'Руководство по распознаванию речи DeepSeek',
    'Guia de reconhecimento de voz da DeepSeek'
  ],
  // These buttons only appear if a provider supplies accountSignIn.
  account: [
    '服务商账户',
    'Provider account',
    'サービスのアカウント',
    'Cuenta del proveedor',
    'Compte du fournisseur',
    'Anbieterkonto',
    'Аккаунт провайдера',
    'Conta do fornecedor'
  ],
  keyRequired: [
    '请检查语音服务配置。DeepSeek 需要单独配置的 API Key。',
    'Check your speech service settings. DeepSeek needs a separate API key.',
    '音声サービスの設定を確認してください。DeepSeek には別途 API キーが必要です。',
    'Revisa la configuración del servicio de voz. DeepSeek requiere su propia clave API.',
    'Vérifiez la configuration du service vocal. DeepSeek exige sa propre clé API.',
    'Einstellungen des Sprachdienstes prüfen. DeepSeek benötigt einen eigenen API-Schlüssel.',
    'Проверьте настройки голосового сервиса. Для DeepSeek нужен отдельный API-ключ.',
    'Verifique a configuração do serviço de voz. A DeepSeek requer uma chave API própria.'
  ],
  keyInvalid: [
    'API Key 无效。请检查为语音服务单独配置的密钥。',
    'Invalid API key. Check the key configured for your speech service.',
    'API キーが無効です。音声サービス用のキーを確認してください。',
    'Clave API no válida. Comprueba la clave del servicio de voz.',
    'Clé API invalide. Vérifiez la clé du service vocal.',
    'Ungültiger API-Schlüssel. Schlüssel des Sprachdienstes prüfen.',
    'Неверный API-ключ. Проверьте ключ голосового сервиса.',
    'Chave API inválida. Verifique a chave do serviço de voz.'
  ],
  quota: [
    '语音服务额度不足。请检查该服务的余额。',
    'Speech limit reached. Check your provider’s balance.',
    '音声サービスの利用上限に達しました。残高を確認してください。',
    'Límite de voz alcanzado. Comprueba el saldo del servicio.',
    'Limite atteinte. Vérifiez le solde du service vocal.',
    'Sprachlimit erreicht. Guthaben beim Anbieter prüfen.',
    'Лимит исчерпан. Проверьте баланс голосового сервиса.',
    'Limite atingido. Verifique o saldo do serviço de voz.'
  ],
  cloudUnavailable: [
    '云端识别不可用',
    'Cloud recognition unavailable',
    'クラウド認識を利用できません',
    'Reconocimiento en la nube no disponible',
    'Reconnaissance cloud indisponible',
    'Cloud-Erkennung nicht verfügbar',
    'Облачное распознавание недоступно',
    'Reconhecimento na nuvem indisponível'
  ],
  useLocal: [
    'DeepSeek 需要单独配置的 API Key。可改用本地识别，录音只在本机处理。',
    'DeepSeek needs a separate API key. Use local recognition to keep recordings on this computer.',
    'DeepSeek には別途 API キーが必要です。ローカル認識では録音を端末内で処理します。',
    'DeepSeek requiere su propia clave API. Usa el reconocimiento local para que las grabaciones se queden aquí.',
    'DeepSeek nécessite sa propre clé API. Utilisez la reconnaissance locale pour garder vos enregistrements ici.',
    'DeepSeek benötigt einen eigenen API-Schlüssel. Bei lokaler Erkennung bleiben Aufnahmen hier.',
    'Для DeepSeek нужен отдельный API-ключ. При локальном распознавании записи остаются на устройстве.',
    'A DeepSeek requer uma chave API própria. Use o reconhecimento local para manter as gravações aqui.'
  ],
  prepareLocal: [
    '请在插件设置中准备本地识别模型。「自动」只在本机处理录音。',
    'Open the plugin settings to prepare local recognition. Automatic keeps recordings on this computer.',
    'プラグイン設定でローカル認識を準備してください。自動では録音を端末内で処理します。',
    'Prepara el reconocimiento local en los ajustes del complemento. El modo automático mantiene las grabaciones aquí.',
    'Préparez la reconnaissance locale dans les réglages du module. En mode automatique, les enregistrements restent ici.',
    'Lokale Erkennung in den Plugin-Einstellungen vorbereiten. Bei Automatik bleiben Aufnahmen hier.',
    'Подготовьте локальное распознавание в настройках плагина. В автоматическом режиме записи остаются на устройстве.',
    'Prepare o reconhecimento local nas definições do plugin. O modo automático mantém as gravações aqui.'
  ],
  unprepared: [
    '本地模型尚未就绪，可能需要下载缺少的文件。',
    'The local model isn’t ready. Missing files may need to be downloaded.',
    'ローカルモデルの準備ができていません。不足分のダウンロードが必要な場合があります。',
    'El modelo local no está listo. Puede que haya que descargar archivos que faltan.',
    'Le modèle local n’est pas prêt. Il faudra peut-être télécharger les fichiers manquants.',
    'Das lokale Modell ist nicht bereit. Fehlende Dateien müssen ggf. heruntergeladen werden.',
    'Локальная модель не готова. Возможно, нужно скачать недостающие файлы.',
    'O modelo local não está pronto. Pode ser necessário descarregar ficheiros em falta.'
  ],
  openSetup: [
    '打开设置',
    'Open settings',
    '設定を開く',
    'Abrir ajustes',
    'Ouvrir les réglages',
    'Einstellungen öffnen',
    'Открыть настройки',
    'Abrir definições'
  ],
  // Read aloud selects a voice, not a provider. A profile may already use
  // another reader for both the sample sentence and the reply segments.
  reader: [
    '默认使用 Windows 已安装的声音在本机朗读，不消耗 AG 额度。另行配置的云端服务会收到试听文本或回复片段，可能另行收费。DeepSeek 需要独立的 API Key。',
    'Read replies locally with installed Windows voices by default, at no AG cost. A separately configured cloud reader receives sample text or reply segments and may charge you. DeepSeek needs its own API key.',
    '既定の Windows 音声は端末内で動作し、AG の残高を使いません。別途設定したクラウドには試聴用の文や返信の一部が送信され、料金がかかる場合があります。DeepSeek には専用の API キーが必要です。',
    'Las voces de Windows leen en local por defecto sin gastar saldo de AG. Un lector en la nube configurado aparte recibe el texto de prueba o partes de la respuesta y puede cobrarte. DeepSeek requiere su propia clave API.',
    'Par défaut, les voix Windows lisent en local sans frais AG. Un service cloud configuré séparément reçoit le texte d’essai ou des extraits de la réponse et peut les facturer. DeepSeek exige sa propre clé API.',
    'Standardmäßig lesen Windows-Stimmen lokal ohne AG-Kosten vor. Ein separat eingerichteter Cloud-Dienst erhält den Beispieltext oder Antwortabschnitte und kann Gebühren erheben. DeepSeek benötigt einen eigenen API-Schlüssel.',
    'По умолчанию голоса Windows читают локально без списаний AG. Отдельно настроенный облачный сервис получает текст примера или части ответа и может взимать плату. Для DeepSeek нужен отдельный API-ключ.',
    'Por predefinição, as vozes do Windows leem localmente sem custos de AG. Um leitor na nuvem configurado à parte recebe o texto de exemplo ou partes da resposta e pode cobrar. A DeepSeek requer uma chave API própria.'
  ],
  readerUnavailable: [
    '无法朗读。请检查系统声音或另行配置的朗读服务。',
    'Read aloud is unavailable. Check your system voices or configured reader.',
    '読み上げができません。システム音声または設定したサービスを確認してください。',
    'Lectura no disponible. Comprueba las voces del sistema o el lector configurado.',
    'Lecture indisponible. Vérifiez les voix du système ou le service configuré.',
    'Vorlesen nicht verfügbar. Systemstimmen oder eingerichteten Dienst prüfen.',
    'Чтение недоступно. Проверьте системные голоса или настроенный сервис.',
    'Leitura indisponível. Verifique as vozes do sistema ou o leitor configurado.'
  ],
  sampleCredential: [
    '试听失败。请检查朗读服务的 API Key 或余额。',
    'Couldn’t play the sample. Check the reader’s API key or balance.',
    '試聴できません。読み上げサービスの API キーまたは残高を確認してください。',
    'No se pudo reproducir la muestra. Comprueba la clave API o el saldo del lector.',
    'Échec de l’essai. Vérifiez la clé API ou le solde du service de lecture.',
    'Hörprobe fehlgeschlagen. API-Schlüssel oder Guthaben des Dienstes prüfen.',
    'Не удалось воспроизвести пример. Проверьте API-ключ или баланс сервиса.',
    'Falha na reprodução da amostra. Verifique a chave API ou o saldo do leitor.'
  ],
  language: [
    '请选用与文字语言匹配的声音。可在 Windows 语音设置中添加其他声音。',
    'Match the voice to the text language. Add voices in Windows speech settings.',
    '本文に合う言語の音声を選択してください。Windows 設定で音声を追加できます。',
    'Elige una voz para el idioma del texto. Puedes añadir voces en Windows.',
    'Choisissez une voix adaptée à la langue. Ajoutez des voix dans Windows.',
    'Passende Stimme wählen. Weitere Stimmen in Windows hinzufügen.',
    'Выберите голос для языка текста. Новые голоса можно добавить в Windows.',
    'Escolha uma voz adequada ao idioma. Adicione vozes nas definições do Windows.'
  ],
  guide: [
    'DeepSeek 云端朗读说明',
    'DeepSeek cloud TTS guide',
    'DeepSeek クラウド音声ガイド',
    'Guía de voz en la nube de DeepSeek',
    'Guide vocal cloud de DeepSeek',
    'DeepSeek-Cloud-Sprachleitfaden',
    'Руководство по облачной речи DeepSeek',
    'Guia de voz na nuvem da DeepSeek'
  ]
}

const clients = {
  input: {
    name: 'dsh-experimental-client-ui-voice-input',
    sha: '914ebf92b9a85012afe6ef778b7f4c31059ff85597a62358cff00548c8e3df79',
    fields: {
      local: 'local',
      cloud: 'cloud',
      cloudBilling: 'cloudBilling',
      cloudGuide: 'cloudGuide',
      'selection.autoHelp': 'auto',
      permission: 'permission',
      'setupPrompt.body': 'local',
      'setup.local': 'local',
      'preparation.unprepared': 'unprepared',
      'unavailable.sign-in-required': 'keyRequired',
      signIn: 'account',
      'signInPrompt.title': 'cloudUnavailable',
      'signInPrompt.body': 'useLocal',
      'choicePrompt.body': 'prepareLocal',
      'choicePrompt.download': 'openSetup',
      'failure.sign-in-required': 'useLocal',
      'failure.quota-exceeded': 'quota',
      'failure.api-key-invalid': 'keyInvalid'
    }
  },
  output: {
    name: 'dsh-client-ui-read-aloud',
    sha: '24e5df971ed2080cb50e1c3daafeba1b062a296baeeadfb5ab3fb7e3fbc81279',
    fields: {
      'settings.billing': 'reader',
      'settings.languages': 'language',
      'settings.guide': 'guide',
      'settings.unavailable': 'readerUnavailable',
      'settings.signInRequired': 'keyRequired',
      'settings.signIn': 'account',
      'notice.sign-in-required': 'keyRequired',
      'notice.api-key-invalid': 'keyInvalid',
      'notice.quota-exceeded': 'quota',
      'sample.credential': 'sampleCredential'
    }
  }
}
export function localVoiceStrings(kind, source) {
  const { sha, fields } = clients[kind]
  if (createHash('sha256').update(source).digest('hex') !== sha)
    throw Error('Review ' + kind + ' client translations')
  let content = source
  for (const [key, translation] of Object.entries(fields)) {
    const name = key.replaceAll('.', '[.]')
    const backtick = String.fromCharCode(96)
    const pattern = new RegExp(
      '([,{](?:"' + name + '"|' + name + '):)' + backtick + '[^' + backtick + ']*' + backtick,
      'g'
    )
    let i = 0
    content = content.replace(
      pattern,
      (_, prefix) => prefix + JSON.stringify(system(messages[translation][i++]))
    )
    if (i !== locales.length) throw Error('Review ' + key + ' locale order')
  }
  return kind === 'input' ? voiceChoiceClient(content) : content
}
const help = {
  input: {
    zh: '点击输入框的麦克风开始或停止听写，校对草稿后再发送。默认和「自动」都在本机识别。只有在「识别服务」中手动选择云端，录音才会发送给所选服务商，可能另行收费。DeepSeek 需要单独配置的 API Key，不使用 AG 模型密钥。0.4.0 的 DeepSeek 选项需重新选择。',
    en: 'Dictate in the composer and review your draft before sending. The default and Automatic stay local. If you choose a cloud provider under Recognition service, it receives recordings and may charge you. DeepSeek needs a separate API key and never uses your AG model key. To keep using DeepSeek after 0.4.0, choose it again.'
  },
  output: {
    zh: '在这里试听和选择声音，在回复下方点击「朗读」。默认使用 Windows 系统声音，本机朗读不消耗 AG 额度。另行配置的云端服务会收到试听文本或回复片段，可能另行收费。DeepSeek 需要独立的 API Key。',
    en: 'Preview and choose a voice here. Select Read aloud under a reply. Windows voices run locally by default at no AG cost. A separately configured cloud reader receives sample or reply text and may charge you. DeepSeek needs its own API key.'
  }
}
export async function adaptVoiceCopy(source, target, kind, bundle) {
  const client = join(clients[kind].name, 'lib', 'client.js')
  const file = join(target, client)
  if ((await realpath(file)) !== file) throw Error('Unexpected speech client')
  const original = await readFile(join(source, client), 'utf8')
  const next = localVoiceStrings(kind, original)
  const current = await readFile(file, 'utf8')
  if (current !== original && current !== next) throw Error('Voice client has changed')
  await writeFile(file, next)
  for (const [i, locale] of locales.entries()) {
    const path = join(bundle, 'locale', locale + '.json')
    const catalog = JSON.parse(await readFile(join(source, path), 'utf8'))
    if (typeof catalog.meta?.description !== 'string') throw Error('Review plugin metadata')
    catalog.meta.description = system(messages[kind][i])
    await writeFile(join(target, path), JSON.stringify(catalog, null, 2) + '\n')
  }
  await mkdir(join(target, bundle, 'docs'), { recursive: true })
  for (const [lang, copy] of Object.entries(help[kind]))
    await writeFile(
      join(target, bundle, 'docs', lang === 'zh' ? 'DETAIL.zh.md' : 'DETAIL.md'),
      system(copy) + '\n'
    )
}
