#pragma once

#include <Arduino.h>

#include "config.h"

#define LM_CLOUD_WIFI_OFF 0
#define LM_CLOUD_WIFI_CONNECTING 1
#define LM_CLOUD_WIFI_CONNECTED 2
#define LM_CLOUD_WIFI_ERROR 3

#define LM_CLOUD_STATE_DISABLED 0
#define LM_CLOUD_STATE_CONNECTING 1
#define LM_CLOUD_STATE_PENDING 2
#define LM_CLOUD_STATE_SYNCED 3
#define LM_CLOUD_STATE_ERROR 4
#define LM_CLOUD_STATE_AUTH 5

#define LM_CLOUD_NODE_UNKNOWN 0
#define LM_CLOUD_NODE_PENDING 1
#define LM_CLOUD_NODE_APPROVED 2
#define LM_CLOUD_NODE_REJECTED 3

#define LM_CLOUD_ROLE_MEMBER 0
#define LM_CLOUD_ROLE_APPROVER 1
#define LM_CLOUD_ROLE_SUPER 2

struct CloudStatus {
  bool wifiConfigured;
  bool apiConfigured;
  bool wifiConnected;
  uint8_t wifiState;
  uint8_t cloudState;
  uint8_t nodeStatus;
  uint8_t nodeRole;
  uint8_t invitations;
  uint8_t groups;
  uint32_t revision;
  uint32_t lastSyncAgeS;
  char error[LM_CLOUD_ERROR_MAX];
};

void cloudBegin();
void cloudLoop();
bool cloudQueueConfigJson(const char *json, size_t length);
void cloudCopyStatus(CloudStatus &status);
