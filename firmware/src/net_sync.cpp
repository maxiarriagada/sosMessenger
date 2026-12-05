#include "net_sync.h"

#if ROLE_NODE

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>
#include <string.h>
#include <time.h>

#include "cloud_ca.h"
#include "group_store.h"
#include "radio_link.h"

namespace {

struct CloudConfig {
  char wifiSsid[LM_CLOUD_WIFI_SSID_MAX + 1];
  char wifiPass[LM_CLOUD_WIFI_PASS_MAX + 1];
  char apiUrl[LM_CLOUD_API_URL_MAX + 1];
  char fleetCode[LM_CLOUD_FLEET_CODE_MAX + 1];
  char enrollSecret[LM_CLOUD_ENROLL_SECRET_MAX + 1];
  char token[LM_CLOUD_TOKEN_MAX + 1];
  uint32_t revision;
};

const char *kNamespace = "lm_cloud";

CloudConfig g_config;
CloudStatus g_status;
SemaphoreHandle_t g_mutex = nullptr;
char g_pendingJson[LM_CLOUD_CONFIG_JSON_MAX + 1];
size_t g_pendingLength = 0;
bool g_hasPendingConfig = false;
bool g_forceSync = false;
uint32_t g_lastSyncAt = 0;
bool g_wifiAttemptActive = false;
bool g_wifiWasConnected = false;
uint32_t g_wifiAttemptAt = 0;
bool g_timeSyncStarted = false;
uint32_t g_timeSyncAt = 0;

GroupRecord g_parsedGroups[LM_GROUP_MAX];
GroupInvitationRecord g_parsedInvites[LM_GROUP_INVITE_MAX];

void lock() {
  if (g_mutex != nullptr) {
    xSemaphoreTake(g_mutex, portMAX_DELAY);
  }
}

void unlock() {
  if (g_mutex != nullptr) {
    xSemaphoreGive(g_mutex);
  }
}

void copyRaw(char *dest, size_t destSize, const String &value) {
  if (dest == nullptr || destSize == 0) {
    return;
  }
  size_t length = value.length();
  if (length >= destSize) {
    length = destSize - 1;
  }
  if (length > 0) {
    memcpy(dest, value.c_str(), length);
  }
  dest[length] = '\0';
}

void copyText(char *dest, size_t destSize, const String &value) {
  String trimmed = value;
  trimmed.trim();
  copyRaw(dest, destSize, trimmed);
}

void clearConfig(CloudConfig &config) {
  memset(&config, 0, sizeof(config));
}

bool wifiConfigured(const CloudConfig &config) {
  return config.wifiSsid[0] != '\0';
}

bool apiConfigured(const CloudConfig &config) {
  return config.apiUrl[0] != '\0' && config.fleetCode[0] != '\0' &&
         config.enrollSecret[0] != '\0';
}

void loadConfig() {
  clearConfig(g_config);
  Preferences prefs;
  if (!prefs.begin(kNamespace, true)) {
    return;
  }
  copyRaw(g_config.wifiSsid, sizeof(g_config.wifiSsid),
          prefs.getString("wifi_ssid", ""));
  copyRaw(g_config.wifiPass, sizeof(g_config.wifiPass),
          prefs.getString("wifi_pass", ""));
  copyText(g_config.apiUrl, sizeof(g_config.apiUrl),
           prefs.getString("api_url", ""));
  copyText(g_config.fleetCode, sizeof(g_config.fleetCode),
           prefs.getString("fleet_code", ""));
  copyText(g_config.enrollSecret, sizeof(g_config.enrollSecret),
           prefs.getString("enroll_secret", ""));
  copyText(g_config.token, sizeof(g_config.token), prefs.getString("token", ""));
  g_config.revision = prefs.getUInt("revision", 0);
  prefs.end();
}

void saveConfigLocked() {
  Preferences prefs;
  if (!prefs.begin(kNamespace, false)) {
    Serial.println("[cloud] NVS write open failed");
    return;
  }
  prefs.putString("wifi_ssid", g_config.wifiSsid);
  prefs.putString("wifi_pass", g_config.wifiPass);
  prefs.putString("api_url", g_config.apiUrl);
  prefs.putString("fleet_code", g_config.fleetCode);
  prefs.putString("enroll_secret", g_config.enrollSecret);
  prefs.putString("token", g_config.token);
  prefs.putUInt("revision", g_config.revision);
  prefs.end();
}

void copyConfig(CloudConfig &out) {
  lock();
  out = g_config;
  unlock();
}

void refreshConfigFlagsLocked() {
  g_status.wifiConfigured = wifiConfigured(g_config);
  g_status.apiConfigured = apiConfigured(g_config);
  if (!g_status.wifiConfigured) {
    g_status.wifiState = LM_CLOUD_WIFI_OFF;
    g_status.wifiConnected = false;
  }
  if (!g_status.apiConfigured) {
    g_status.cloudState = LM_CLOUD_STATE_DISABLED;
  }
}

void setCloudError(const String &message,
                   uint8_t state = LM_CLOUD_STATE_ERROR) {
  lock();
  g_status.cloudState = state;
  copyText(g_status.error, sizeof(g_status.error), message);
  unlock();
  Serial.printf("[cloud] error: %s\n", message.c_str());
}

void clearCloudErrorLocked() {
  g_status.error[0] = '\0';
}

uint8_t parseNodeStatus(const String &value) {
  if (value == "approved") {
    return LM_CLOUD_NODE_APPROVED;
  }
  if (value == "pending") {
    return LM_CLOUD_NODE_PENDING;
  }
  if (value == "rejected") {
    return LM_CLOUD_NODE_REJECTED;
  }
  return LM_CLOUD_NODE_UNKNOWN;
}

uint8_t parseNodeRole(const String &value) {
  if (value == "super_admin") {
    return LM_CLOUD_ROLE_SUPER;
  }
  if (value == "approver") {
    return LM_CLOUD_ROLE_APPROVER;
  }
  return LM_CLOUD_ROLE_MEMBER;
}

uint8_t parseMemberStatus(const String &value) {
  if (value == "accepted") {
    return LM_GROUP_STATUS_ACCEPTED;
  }
  if (value == "rejected") {
    return LM_GROUP_STATUS_REJECTED;
  }
  return LM_GROUP_STATUS_INVITED;
}

String joinUrl(const char *base, const char *path) {
  String url(base != nullptr ? base : "");
  while (url.endsWith("/")) {
    url.remove(url.length() - 1);
  }
  url += path;
  return url;
}

int httpPost(const String &url, const String &body, const String &token,
             String &response, String &error) {
  HTTPClient http;
  WiFiClient plainClient;
  WiFiClientSecure secureClient;
  bool begun = false;

  if (url.startsWith("https://")) {
    secureClient.setCACert(LM_CLOUD_CA_PEM);
    begun = http.begin(secureClient, url);
  } else {
    begun = http.begin(plainClient, url);
  }
  if (!begun) {
    error = "No se pudo iniciar HTTP.";
    return -1;
  }

  http.setTimeout((uint16_t)LM_CLOUD_HTTP_TIMEOUT_MS);
  http.setReuse(false);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Accept", "application/json");
  if (token.length() > 0) {
    http.addHeader("Authorization", String("Bearer ") + token);
  }

  const int status = http.POST(body);
  response = http.getString();
  if (status < 0) {
    error = http.errorToString(status);
  }
  http.end();
  return status;
}

String apiErrorMessage(const String &response, int status) {
  JsonDocument doc;
  if (!response.isEmpty() &&
      !deserializeJson(doc, response.c_str(), response.length())) {
    const char *message = doc["error"] | "";
    if (message != nullptr && message[0] != '\0') {
      return String(message);
    }
  }
  return String("HTTP ") + status;
}

bool doEnroll(const CloudConfig &config) {
  JsonDocument doc;
  doc["fleetCode"] = config.fleetCode;
  doc["nodeId"] = radioNodeId();
  doc["enrollSecret"] = config.enrollSecret;
  doc["clientId"] = String("esp32-") + radioNodeId();
  doc["platform"] = "esp32";

  String body;
  serializeJson(doc, body);

  String response;
  String error;
  const int status =
      httpPost(joinUrl(config.apiUrl, "/v1/enroll"), body, "", response, error);
  if (status != 200) {
    setCloudError(status > 0 ? apiErrorMessage(response, status) : error);
    return false;
  }

  JsonDocument reply;
  if (deserializeJson(reply, response.c_str(), response.length())) {
    setCloudError("Respuesta de enrolamiento inválida.");
    return false;
  }

  String token = reply["token"] | "";
  if (token.length() == 0) {
    setCloudError("El servidor no devolvió token.");
    return false;
  }

  const String nodeStatus = reply["node"]["status"] | "";
  const String nodeRole = reply["node"]["role"] | "";
  uint32_t revision = reply["fleet"]["revision"] | 0;

  lock();
  copyText(g_config.token, sizeof(g_config.token), token);
  g_config.revision = revision;
  refreshConfigFlagsLocked();
  g_status.nodeStatus = parseNodeStatus(nodeStatus);
  g_status.nodeRole = parseNodeRole(nodeRole);
  g_status.revision = revision;
  g_status.cloudState = g_status.nodeStatus == LM_CLOUD_NODE_APPROVED
                            ? LM_CLOUD_STATE_CONNECTING
                            : LM_CLOUD_STATE_PENDING;
  clearCloudErrorLocked();
  saveConfigLocked();
  unlock();

  Serial.printf("[cloud] enrolled node=%s status=%s role=%s rev=%lu\n",
                radioNodeId(), nodeStatus.c_str(), nodeRole.c_str(),
                (unsigned long)revision);
  return true;
}

size_t parseGroups(JsonArrayConst source, const char *ownId,
                   GroupRecord *out, size_t maxCount) {
  size_t count = 0;
  for (JsonVariantConst item : source) {
    if (count >= maxCount || !item.is<JsonObjectConst>()) {
      break;
    }
    const JsonObjectConst group = item.as<JsonObjectConst>();
    if (!group["deletedAt"].isNull()) {
      continue;
    }

    const String groupId = group["id"] | "";
    const String groupName = group["name"] | "";
    const String ownerNodeId = group["ownerNodeId"] | "";
    if (groupId.length() == 0 || groupName.length() == 0) {
      continue;
    }

    bool include = strcmp(ownerNodeId.c_str(), ownId) == 0;
    const JsonArrayConst members = group["members"].as<JsonArrayConst>();
    for (JsonVariantConst memberValue : members) {
      if (!memberValue.is<JsonObjectConst>()) {
        continue;
      }
      const String memberId = memberValue["nodeId"] | "";
      if (strcmp(memberId.c_str(), ownId) == 0) {
        include = true;
        break;
      }
    }
    if (!include) {
      continue;
    }

    GroupRecord &record = out[count];
    memset(&record, 0, sizeof(record));
    copyText(record.id, sizeof(record.id), groupId);
    copyText(record.name, sizeof(record.name), groupName);
    copyText(record.ownerNodeId, sizeof(record.ownerNodeId), ownerNodeId);

    size_t memberCount = 0;
    for (JsonVariantConst memberValue : members) {
      if (memberCount >= LM_GROUP_MEMBERS_MAX ||
          !memberValue.is<JsonObjectConst>()) {
        continue;
      }
      const String memberId = memberValue["nodeId"] | "";
      if (memberId.length() == 0) {
        continue;
      }
      GroupMemberRecord &member = record.members[memberCount++];
      copyText(member.nodeId, sizeof(member.nodeId), memberId);
      member.status = parseMemberStatus(memberValue["status"] | "");
    }
    record.memberCount = (uint8_t)memberCount;
    count++;
  }
  return count;
}

size_t parseInvitations(JsonArrayConst source, GroupInvitationRecord *out,
                        size_t maxCount) {
  size_t count = 0;
  for (JsonVariantConst item : source) {
    if (count >= maxCount || !item.is<JsonObjectConst>()) {
      break;
    }
    const String groupId = item["groupId"] | "";
    const String groupName = item["groupName"] | "";
    if (groupId.length() == 0 || groupName.length() == 0) {
      continue;
    }
    GroupInvitationRecord &record = out[count];
    memset(&record, 0, sizeof(record));
    copyText(record.groupId, sizeof(record.groupId), groupId);
    copyText(record.groupName, sizeof(record.groupName), groupName);
    copyText(record.ownerNodeId, sizeof(record.ownerNodeId),
             item["ownerNodeId"] | "");
    count++;
  }
  return count;
}

bool doSync(const CloudConfig &config) {
  JsonDocument doc;
  doc["sinceRevision"] = config.revision;
  doc["ops"].to<JsonArray>();

  String body;
  serializeJson(doc, body);

  String response;
  String error;
  const int status = httpPost(joinUrl(config.apiUrl, "/v1/sync"), body,
                              config.token, response, error);
  if (status == 401) {
    lock();
    g_config.token[0] = '\0';
    g_config.revision = 0;
    saveConfigLocked();
    g_status.cloudState = LM_CLOUD_STATE_AUTH;
    copyText(g_status.error, sizeof(g_status.error),
             "Token inválido; falta enrolar.");
    unlock();
    return false;
  }
  if (status != 200) {
    setCloudError(status > 0 ? apiErrorMessage(response, status) : error);
    return false;
  }

  JsonDocument reply;
  if (deserializeJson(reply, response.c_str(), response.length())) {
    setCloudError("Respuesta de sincronización inválida.");
    return false;
  }

  const String nodeStatus = reply["node"]["status"] | "";
  const String nodeRole = reply["node"]["role"] | "";
  const uint8_t parsedStatus = parseNodeStatus(nodeStatus);
  const uint8_t parsedRole = parseNodeRole(nodeRole);
  const uint32_t revision = reply["revision"] | config.revision;
  const bool revisionChanged = revision != config.revision;

  size_t groupCount = 0;
  size_t invitationCount = 0;
  if (parsedStatus == LM_CLOUD_NODE_APPROVED) {
    memset(g_parsedGroups, 0, sizeof(g_parsedGroups));
    memset(g_parsedInvites, 0, sizeof(g_parsedInvites));
    groupCount = parseGroups(reply["groups"].as<JsonArrayConst>(), radioNodeId(),
                             g_parsedGroups, LM_GROUP_MAX);
    invitationCount =
        parseInvitations(reply["invitations"].as<JsonArrayConst>(),
                         g_parsedInvites, LM_GROUP_INVITE_MAX);
    groupStoreReplace(g_parsedGroups, groupCount, g_parsedInvites,
                      invitationCount);
  } else {
    groupStoreClear();
  }

  lock();
  g_config.revision = revision;
  refreshConfigFlagsLocked();
  g_status.nodeStatus = parsedStatus;
  g_status.nodeRole = parsedRole;
  g_status.revision = revision;
  g_status.invitations = (uint8_t)invitationCount;
  g_status.groups = (uint8_t)groupCount;
  g_status.cloudState = parsedStatus == LM_CLOUD_NODE_APPROVED
                            ? LM_CLOUD_STATE_SYNCED
                            : LM_CLOUD_STATE_PENDING;
  clearCloudErrorLocked();
  g_lastSyncAt = millis();
  if (revisionChanged) {
    saveConfigLocked();
  }
  unlock();

  Serial.printf("[cloud] sync node=%s status=%s rev=%lu groups=%u invites=%u\n",
                radioNodeId(), nodeStatus.c_str(), (unsigned long)revision,
                (unsigned)groupCount, (unsigned)invitationCount);
  return true;
}

enum ClockState { CLOCK_SYNCED, CLOCK_PENDING, CLOCK_FAILED };

ClockState ensureClock(uint32_t now) {
  if (time(nullptr) >= 1700000000) {
    g_timeSyncStarted = false;
    return CLOCK_SYNCED;
  }
  if (!g_timeSyncStarted) {
    configTime(0, 0, "pool.ntp.org", "time.cloudflare.com");
    g_timeSyncStarted = true;
    g_timeSyncAt = now;
    Serial.println("[cloud] syncing clock for HTTPS");
    return CLOCK_PENDING;
  }
  if ((uint32_t)(now - g_timeSyncAt) >= LM_CLOUD_TIME_SYNC_MS) {
    g_timeSyncStarted = false;
    return CLOCK_FAILED;
  }
  return CLOCK_PENDING;
}

bool ensureWifi(const CloudConfig &config) {
  if (!wifiConfigured(config)) {
    lock();
    g_status.wifiState = LM_CLOUD_WIFI_OFF;
    g_status.wifiConnected = false;
    refreshConfigFlagsLocked();
    unlock();
    return false;
  }

  if (WiFi.status() == WL_CONNECTED) {
    if (!g_wifiWasConnected) {
      g_wifiWasConnected = true;
      g_wifiAttemptActive = false;
      g_timeSyncStarted = false;
      Serial.printf("[cloud] wifi connected ip=%s channel=%d\n",
                    WiFi.localIP().toString().c_str(), WiFi.channel());
      if (WiFi.channel() != LM_AP_CHANNEL) {
        Serial.printf("[cloud] warning: ESP-NOW espera canal %d\n",
                      LM_AP_CHANNEL);
      }
    }
    lock();
    g_status.wifiConnected = true;
    g_status.wifiState = LM_CLOUD_WIFI_CONNECTED;
    unlock();
    return true;
  }

  if (g_wifiWasConnected) {
    g_wifiWasConnected = false;
    g_wifiAttemptActive = false;
    g_timeSyncStarted = false;
    Serial.println("[cloud] wifi disconnected");
  }

  if (!g_wifiAttemptActive) {
    WiFi.disconnect(false, false);
    WiFi.begin(config.wifiSsid, config.wifiPass);
    g_wifiAttemptActive = true;
    g_wifiAttemptAt = millis();
    lock();
    g_status.wifiConnected = false;
    g_status.wifiState = LM_CLOUD_WIFI_CONNECTING;
    unlock();
    Serial.printf("[cloud] wifi connecting ssid=\"%s\"\n", config.wifiSsid);
    return false;
  }

  if ((uint32_t)(millis() - g_wifiAttemptAt) >= LM_CLOUD_WIFI_CONNECT_MS) {
    g_wifiAttemptActive = false;
    WiFi.disconnect(false, false);
    lock();
    g_status.wifiConnected = false;
    g_status.wifiState = LM_CLOUD_WIFI_ERROR;
    copyText(g_status.error, sizeof(g_status.error),
             "No se pudo conectar a WiFi.");
    unlock();
    Serial.println("[cloud] wifi connect timeout");
  }
  return false;
}

void applyConfigJson(const char *json, size_t length) {
  JsonDocument doc;
  const DeserializationError error =
      deserializeJson(doc, json, length);
  if (error) {
    setCloudError(String("Configuración inválida: ") + error.c_str());
    return;
  }

  CloudConfig next;
  copyConfig(next);

  const bool clear = doc["clear"] | false;
  const bool hasWifiSsid = !doc["wifiSsid"].isNull();
  const bool hasWifiPass = !doc["wifiPass"].isNull();
  const bool hasUrl = !doc["url"].isNull();
  const bool hasFleet = !doc["fleetCode"].isNull();
  const bool hasSecret = !doc["enrollSecret"].isNull();

  if (clear) {
    clearConfig(next);
  } else {
    if (hasWifiSsid != hasWifiPass) {
      setCloudError("WiFi incompleto: enviá SSID y clave.");
      return;
    }
    if (hasUrl || hasFleet || hasSecret) {
      if (!hasUrl || !hasFleet || !hasSecret) {
        setCloudError("Nube incompleta: URL, flota y secreto.");
        return;
      }
    }
  }

  bool changedWifi = false;
  bool changedApi = false;

  if (!clear && hasWifiSsid) {
    CloudConfig previous = next;
    copyRaw(next.wifiSsid, sizeof(next.wifiSsid), doc["wifiSsid"] | "");
    copyRaw(next.wifiPass, sizeof(next.wifiPass), doc["wifiPass"] | "");
    if (next.wifiSsid[0] == '\0') {
      setCloudError("El SSID de WiFi no puede quedar vacío.");
      return;
    }
    changedWifi = strcmp(previous.wifiSsid, next.wifiSsid) != 0 ||
                  strcmp(previous.wifiPass, next.wifiPass) != 0;
  }

  if (!clear && hasUrl) {
    CloudConfig previous = next;
    String rawUrl = doc["url"] | "";
    rawUrl.trim();
    while (rawUrl.endsWith("/")) {
      rawUrl.remove(rawUrl.length() - 1);
    }
    if (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) {
      setCloudError("La URL debe comenzar con http:// o https://.");
      return;
    }
    copyText(next.apiUrl, sizeof(next.apiUrl), rawUrl);
    copyText(next.fleetCode, sizeof(next.fleetCode), doc["fleetCode"] | "");
    copyText(next.enrollSecret, sizeof(next.enrollSecret),
             doc["enrollSecret"] | "");
    if (!apiConfigured(next)) {
      setCloudError("Nube incompleta: URL, flota y secreto.");
      return;
    }
    changedApi = strcmp(previous.apiUrl, next.apiUrl) != 0 ||
                 strcmp(previous.fleetCode, next.fleetCode) != 0 ||
                 strcmp(previous.enrollSecret, next.enrollSecret) != 0;
  }

  if (clear || changedApi) {
    next.token[0] = '\0';
    next.revision = 0;
  }

  lock();
  g_config = next;
  if (clear || changedApi) {
    g_lastSyncAt = 0;
  }
  g_status.revision = g_config.revision;
  refreshConfigFlagsLocked();
  clearCloudErrorLocked();
  saveConfigLocked();
  g_forceSync = true;
  unlock();

  if (changedWifi || clear) {
    g_wifiAttemptActive = false;
    g_wifiWasConnected = false;
    g_timeSyncStarted = false;
    WiFi.disconnect(false, false);
  }

  Serial.printf("[cloud] config updated wifi=%s api=%s changedWifi=%u "
                "changedApi=%u\n",
                g_config.wifiSsid, g_config.apiUrl, (unsigned)changedWifi,
                (unsigned)changedApi);
}

void cloudTask(void *) {
  uint32_t nextSyncAt = 0;

  for (;;) {
    char localJson[LM_CLOUD_CONFIG_JSON_MAX + 1];
    size_t localLength = 0;
    bool hasConfig = false;

    lock();
    if (g_hasPendingConfig) {
      localLength = g_pendingLength;
      memcpy(localJson, g_pendingJson, localLength);
      localJson[localLength] = '\0';
      g_hasPendingConfig = false;
      hasConfig = true;
    }
    unlock();

    if (hasConfig) {
      applyConfigJson(localJson, localLength);
    }

    CloudConfig config;
    copyConfig(config);

    if (!wifiConfigured(config) || !apiConfigured(config)) {
      lock();
      refreshConfigFlagsLocked();
      if (!wifiConfigured(config) || !apiConfigured(config)) {
        g_status.cloudState = LM_CLOUD_STATE_DISABLED;
      }
      unlock();
      vTaskDelay(pdMS_TO_TICKS(2000));
      continue;
    }

    const bool wifiOk = ensureWifi(config);
    const uint32_t now = millis();
    bool force = false;
    lock();
    force = g_forceSync;
    if (wifiOk && g_status.cloudState == LM_CLOUD_STATE_DISABLED) {
      g_status.cloudState = LM_CLOUD_STATE_CONNECTING;
    }
    unlock();

    if (wifiOk && strncmp(config.apiUrl, "https://", 8) == 0) {
      const ClockState clock = ensureClock(now);
      if (clock == CLOCK_PENDING) {
        vTaskDelay(pdMS_TO_TICKS(500));
        continue;
      }
      if (clock == CLOCK_FAILED) {
        setCloudError("No se pudo sincronizar la hora para HTTPS.");
        nextSyncAt = millis() + LM_CLOUD_RETRY_MS;
        vTaskDelay(pdMS_TO_TICKS(500));
        continue;
      }
    }

    if (wifiOk && (force || (int32_t)(now - nextSyncAt) >= 0)) {
      lock();
      g_forceSync = false;
      g_status.cloudState = LM_CLOUD_STATE_CONNECTING;
      clearCloudErrorLocked();
      unlock();

      bool ok = true;
      if (config.token[0] == '\0') {
        ok = doEnroll(config);
        if (ok) {
          copyConfig(config);
        }
      }
      if (ok && config.token[0] != '\0') {
        ok = doSync(config);
      }
      nextSyncAt = millis() + (ok ? LM_CLOUD_SYNC_INTERVAL_MS
                                  : LM_CLOUD_RETRY_MS);
    }

    vTaskDelay(pdMS_TO_TICKS(500));
  }
}

} // namespace

void cloudBegin() {
  groupStoreBegin();

  if (g_mutex == nullptr) {
    g_mutex = xSemaphoreCreateMutex();
  }
  memset(&g_status, 0, sizeof(g_status));
  g_status.wifiState = LM_CLOUD_WIFI_OFF;
  g_status.cloudState = LM_CLOUD_STATE_DISABLED;

  lock();
  loadConfig();
  refreshConfigFlagsLocked();
  g_status.revision = g_config.revision;
  g_forceSync = true;
  unlock();

  WiFi.setAutoReconnect(false);
  Serial.printf("[cloud] config wifi=%s api=%s token=%s rev=%lu\n",
                g_config.wifiSsid, g_config.apiUrl,
                g_config.token[0] != '\0' ? "yes" : "no",
                (unsigned long)g_config.revision);

  if (xTaskCreatePinnedToCore(cloudTask, "lm-cloud", LM_CLOUD_TASK_STACK,
                              nullptr, 1, nullptr, 0) != pdPASS) {
    Serial.println("[cloud] task creation failed");
  }
}

void cloudLoop() {}

bool cloudQueueConfigJson(const char *json, size_t length) {
  if (json == nullptr || length == 0 || length > LM_CLOUD_CONFIG_JSON_MAX) {
    return false;
  }
  lock();
  memcpy(g_pendingJson, json, length);
  g_pendingJson[length] = '\0';
  g_pendingLength = length;
  g_hasPendingConfig = true;
  unlock();
  return true;
}

void cloudCopyStatus(CloudStatus &status) {
  lock();
  status = g_status;
  status.lastSyncAgeS =
      g_lastSyncAt == 0 ? 0 : (uint32_t)(millis() - g_lastSyncAt) / 1000UL;
  status.groups = (uint8_t)groupStoreCount();
  status.invitations = (uint8_t)groupStoreInvitationCount();
  unlock();
}

#else

void cloudBegin() {}
void cloudLoop() {}
bool cloudQueueConfigJson(const char *, size_t) { return false; }
void cloudCopyStatus(CloudStatus &status) {
  memset(&status, 0, sizeof(status));
  status.cloudState = LM_CLOUD_STATE_DISABLED;
}

#endif
