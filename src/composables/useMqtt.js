// src/composables/useMqtt.js
import { ref, computed, watch, unref, onMounted, onBeforeUnmount } from 'vue'
import mqtt from 'mqtt'

/**
 * @param {Function} onTelemetria - Callback ao receber JSON em eta/telemetria
 * @param {Function} onAlerta - Callback ao receber alerta em eta/alertas
 * @param {import('vue').Ref<string>|string} perfilUsuario - 'visitante' | 'operador' | 'admin'
 */
export function useMqtt(onTelemetria, onAlerta, perfilUsuario = 'operador') {
  const mqttStatus = ref('offline')
  const etapaAtual = ref('Inicial')

  const isVisitante = computed(() => unref(perfilUsuario) === 'visitante')

  let client = null
  let watchdogTimer = null
  let hardReconnectTimer = null

  const host = import.meta.env.VITE_MQTT_HOST || '90d42cec75d14181b23673d72f964713.s1.eu.hivemq.cloud'
  const port = import.meta.env.VITE_MQTT_PORT || '8884'
  const path = import.meta.env.VITE_MQTT_PATH || '/mqtt'

  const topicoTelemetria = import.meta.env.VITE_MQTT_TOPIC_TELEMETRIA || 'eta/telemetria'
  const topicoAlertas = import.meta.env.VITE_MQTT_TOPIC_ALERTAS || 'eta/alertas'
  const topicoComandos = import.meta.env.VITE_MQTT_TOPIC_COMANDOS || 'eta/comandos'

  function obterCredenciais() {
    if (isVisitante.value) {
      return {
        username: import.meta.env.VITE_MQTT_VISITOR_USER || 'visitante',
        password: import.meta.env.VITE_MQTT_VISITOR_PASS || '12345678',
      }
    }
    return {
      username: import.meta.env.VITE_MQTT_USER || 'operador',
      password: import.meta.env.VITE_MQTT_PASS || 'senha123',
    }
  }

  function limparTimers() {
    window.clearTimeout(watchdogTimer)
    window.clearTimeout(hardReconnectTimer)
  }

  function publicarComando(comandoTexto) {
    const comando = String(comandoTexto).trim()

    // Visitante só tem permissão para solicitar sincronização (UPDATE_ALL)
    if (isVisitante.value && comando !== 'UPDATE_ALL') {
      console.warn(`🔒 Modo visitante: publicação bloqueada (${comando}).`)
      return false
    }

    if (client && client.connected) {
      client.publish(topicoComandos, comando, { qos: 0 }, (err) => {
        if (err) {
          console.error('⚠️ Erro ao publicar comando MQTT:', err)
        } else {
          console.log(`📤 Comando publicado [${topicoComandos}]: ${comando}`)
        }
      })
      return true
    }

    console.warn('Não foi possível publicar comando: Cliente MQTT desconectado.')
    return false
  }

  function reiniciarWatchdog() {
    limparTimers()
    mqttStatus.value = 'online'

    watchdogTimer = window.setTimeout(() => {
      mqttStatus.value = 'offline'
      console.warn('⚠️ Sem telemetria há 5s. Solicitando UPDATE_ALL...')

      if (client && client.connected) {
        publicarComando('UPDATE_ALL')
      }

      hardReconnectTimer = window.setTimeout(() => {
        console.warn('🔄 Conexão sem resposta há 12s. Recriando cliente MQTT...')
        conectar()
      }, 7000)
    }, 5000)
  }

  function conectar() {
    limparTimers()

    if (client) {
      client.removeAllListeners()
      client.end(true)
      client = null
    }

    const url = `wss://${host}:${port}${path}`
    const { username, password } = obterCredenciais()
    const prefixoId = isVisitante.value ? 'visitante_vue_' : 'supervisorio_vue_'

    client = mqtt.connect(url, {
      username,
      password,
      clientId: prefixoId + Math.random().toString(16).substring(2, 8),
      clean: true,
      keepalive: 20,
      reconnectPeriod: 3000,
      connectTimeout: 5000,
    })

    client.on('connect', () => {
      console.log(`✅ Conectado ao HiveMQ como ${username} (${isVisitante.value ? 'visitante' : 'operador'})`)

      client.subscribe([topicoTelemetria, topicoAlertas], (err) => {
        if (err) {
          console.error('Erro ao se inscrever nos tópicos MQTT:', err)
        } else {
          console.log(`📡 Inscrito em: ${topicoTelemetria} e ${topicoAlertas}`)
          publicarComando('UPDATE_ALL')
        }
      })

      reiniciarWatchdog()
    })

    client.on('message', (topic, payload) => {
      const payloadTexto = payload.toString().trim()

      if (topic === topicoTelemetria) {
        reiniciarWatchdog()
        try {
          const pacote = JSON.parse(payloadTexto)
          if (onTelemetria) onTelemetria(pacote)
          if (pacote.etapa_processo !== undefined) {
            etapaAtual.value = pacote.etapa_processo
          }
        } catch (erro) {
          console.error('Erro ao processar JSON de telemetria:', erro)
        }
      } else if (topic === topicoAlertas) {
        const partes = payloadTexto.split(';')
        if (partes.length >= 3) {
          const codigo = partes[0].trim()
          const severidade = Number(partes[1].trim())
          const descricao = partes.slice(2).join(';').trim()

          if (onAlerta) {
            onAlerta({ codigo, severidade, descricao })
          }
        }
      }
    })

    client.on('error', (err) => {
      console.error('⚠️ Erro no cliente MQTT:', err)
      mqttStatus.value = 'offline'
    })

    client.on('close', () => {
      mqttStatus.value = 'offline'
    })
  }

  function aoRetomarConexao() {
    if (document.visibilityState === 'visible' && mqttStatus.value === 'offline') {
      conectar()
    }
  }

  watch(isVisitante, () => {
    conectar()
  })

  onMounted(() => {
    conectar()
    window.addEventListener('online', conectar)
    document.addEventListener('visibilitychange', aoRetomarConexao)
  })

  onBeforeUnmount(() => {
    limparTimers()
    window.removeEventListener('online', conectar)
    document.removeEventListener('visibilitychange', aoRetomarConexao)
    if (client) {
      client.removeAllListeners()
      client.end(true)
      client = null
    }
  })

  return {
    etapaAtual,
    mqttStatus,
    isVisitante,
    publicarComando
  }
}