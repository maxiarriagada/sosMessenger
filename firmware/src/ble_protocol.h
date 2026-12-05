#pragma once

#include <stdint.h>

#include "config.h"
#include "radio_protocol.h"

#define LM_BLE_MAGIC 0x4C42
#define LM_BLE_VERSION 1
#define LM_BLE_TYPE_GPS 1
#define LM_BLE_TYPE_STATUS 2
#define LM_BLE_TYPE_TEXT 3
#define LM_BLE_TYPE_TEXT_ACK 4
#define LM_BLE_TYPE_NAME_CONFIG 5
#define LM_BLE_TYPE_NAME 6
#define LM_BLE_TYPE_CLOUD_CONFIG 7
#define LM_BLE_TYPE_CLOUD_STATUS 8

#define LM_BLE_GPS_FLAG_VALID 0x01
#define LM_BLE_TEXT_FLAG_BROADCAST 0x01
#define LM_BLE_TEXT_ACK_RECEIVED 0
#define LM_BLE_TEXT_ACK_ERROR 1

#define LM_BLE_SERVICE_UUID "4c4d0001-9a1b-4c6d-8e2f-1a2b3c4d5e6f"
#define LM_BLE_GPS_RX_UUID "4c4d0002-9a1b-4c6d-8e2f-1a2b3c4d5e6f"
#define LM_BLE_PEER_TX_UUID "4c4d0003-9a1b-4c6d-8e2f-1a2b3c4d5e6f"
#define LM_BLE_STATUS_UUID "4c4d0004-9a1b-4c6d-8e2f-1a2b3c4d5e6f"
#define LM_BLE_TEXT_RX_UUID "4c4d0005-9a1b-4c6d-8e2f-1a2b3c4d5e6f"
#define LM_BLE_TEXT_TX_UUID "4c4d0006-9a1b-4c6d-8e2f-1a2b3c4d5e6f"
#define LM_BLE_NAME_RX_UUID "4c4d0007-9a1b-4c6d-8e2f-1a2b3c4d5e6f"
#define LM_BLE_NAME_TX_UUID "4c4d0008-9a1b-4c6d-8e2f-1a2b3c4d5e6f"
#define LM_BLE_CLOUD_CONFIG_RX_UUID "4c4d0009-9a1b-4c6d-8e2f-1a2b3c4d5e6f"
#define LM_BLE_CLOUD_STATUS_UUID "4c4d000a-9a1b-4c6d-8e2f-1a2b3c4d5e6f"

#define LM_BLE_CLOUD_FLAG_WIFI_CONFIGURED 0x01
#define LM_BLE_CLOUD_FLAG_API_CONFIGURED 0x02
#define LM_BLE_CLOUD_FLAG_WIFI_CONNECTED 0x04
#define LM_BLE_CLOUD_CONFIG_CHUNK 220

struct BleGpsPacket {
  uint16_t magic;
  uint8_t version;
  uint8_t type;
  uint32_t seq;
  float lat;
  float lon;
  float accuracy;
  int32_t altitudeM;
  uint16_t fixAgeMs;
  uint8_t satellites;
  uint8_t flags;
};

struct BleStatusPacket {
  uint16_t magic;
  uint8_t version;
  uint8_t type;
  char nodeId[LM_NODE_ID_MAX + 1];
  uint8_t hasFix;
  uint8_t gpsSource;
  uint8_t satellites;
  uint8_t peerCount;
  uint8_t reserved[3];
  float lat;
  float lon;
  float accuracy;
  int32_t altitudeM;
  uint16_t fixAgeMs;
  uint16_t bootId;
  uint32_t uptimeS;
  uint32_t seq;
};

struct BleTextPacket {
  uint16_t magic;
  uint8_t version;
  uint8_t type;
  uint32_t msgId;
  uint32_t sentAt;
  char from[LM_NODE_ID_MAX + 1];
  char to[LM_NODE_ID_MAX + 1];
  uint16_t fromBootId;
  uint8_t ttl;
  uint8_t flags;
  uint8_t textLen;
  uint8_t reserved;
  char text[LM_TEXT_MAX];
};

struct BleTextAckPacket {
  uint16_t magic;
  uint8_t version;
  uint8_t type;
  uint32_t msgId;
  char from[LM_NODE_ID_MAX + 1];
  char to[LM_NODE_ID_MAX + 1];
  uint16_t fromBootId;
  uint8_t status;
  uint8_t reserved[3];
};

struct BleNameConfigPacket {
  uint16_t magic;
  uint8_t version;
  uint8_t type;
  char nodeName[LM_NODE_NAME_MAX + 1];
  char vesselName[LM_VESSEL_NAME_MAX + 1];
};

struct BleNamePacket {
  uint16_t magic;
  uint8_t version;
  uint8_t type;
  RadioNameEntry entry;
};

struct BleCloudConfigChunk {
  uint16_t magic;
  uint8_t version;
  uint8_t type;
  uint16_t transferId;
  uint8_t index;
  uint8_t count;
  uint16_t totalLen;
  uint8_t data[LM_BLE_CLOUD_CONFIG_CHUNK];
};

struct BleCloudStatusPacket {
  uint16_t magic;
  uint8_t version;
  uint8_t type;
  char nodeId[LM_NODE_ID_MAX + 1];
  uint8_t flags;
  uint8_t wifiState;
  uint8_t cloudState;
  uint8_t nodeStatus;
  uint8_t nodeRole;
  uint8_t invitations;
  uint8_t groups;
  uint8_t reserved[4];
  uint32_t revision;
  uint32_t lastSyncAgeS;
  char error[LM_CLOUD_ERROR_MAX];
};

static_assert(sizeof(BleGpsPacket) == 28, "BleGpsPacket layout changed");
static_assert(sizeof(BleStatusPacket) == 56, "BleStatusPacket layout changed");
static_assert(sizeof(BleTextPacket) == 232, "BleTextPacket layout changed");
static_assert(sizeof(BleTextPacket) <= 244, "BleTextPacket exceeds BLE MTU");
static_assert(sizeof(BleTextAckPacket) == 48, "BleTextAckPacket layout changed");
static_assert(sizeof(BleNameConfigPacket) == 98,
              "BleNameConfigPacket layout changed");
static_assert(sizeof(BleNamePacket) == 116, "BleNamePacket layout changed");
static_assert(sizeof(BleCloudConfigChunk) == 230,
              "BleCloudConfigChunk layout changed");
static_assert(sizeof(BleCloudStatusPacket) == 88,
              "BleCloudStatusPacket layout changed");
static_assert(sizeof(BleNameConfigPacket) <= 244,
              "BleNameConfigPacket exceeds BLE MTU");
static_assert(sizeof(BleNamePacket) <= 244, "BleNamePacket exceeds BLE MTU");
static_assert(sizeof(BleCloudConfigChunk) <= 244,
              "BleCloudConfigChunk exceeds BLE MTU");
static_assert(sizeof(BleCloudStatusPacket) <= 244,
              "BleCloudStatusPacket exceeds BLE MTU");
