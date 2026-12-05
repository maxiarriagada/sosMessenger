#include "group_store.h"

#if ROLE_NODE

#include <Preferences.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <string.h>

namespace {

const uint32_t kGroupsMagic = 0x4C475230;
const uint32_t kInvitesMagic = 0x4C495630;
const uint16_t kStoreVersion = 1;
const char *kNamespace = "lm_groups";

struct StoreHeader {
  uint32_t magic;
  uint16_t version;
  uint16_t count;
};

GroupRecord g_groups[LM_GROUP_MAX];
size_t g_groupCount = 0;
GroupInvitationRecord g_invitations[LM_GROUP_INVITE_MAX];
size_t g_invitationCount = 0;
SemaphoreHandle_t g_mutex = nullptr;
uint8_t
    g_groupBlob[sizeof(StoreHeader) + LM_GROUP_MAX * sizeof(GroupRecord)];
uint8_t
    g_inviteBlob[sizeof(StoreHeader) +
                 LM_GROUP_INVITE_MAX * sizeof(GroupInvitationRecord)];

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

void clearInvitation(GroupInvitationRecord &invite) {
  memset(&invite, 0, sizeof(invite));
}

void clearGroup(GroupRecord &group) {
  memset(&group, 0, sizeof(group));
}

void persistLocked() {
  Preferences prefs;
  if (!prefs.begin(kNamespace, false)) {
    Serial.println("[groups] NVS write open failed");
    return;
  }

  StoreHeader header;
  header.magic = kGroupsMagic;
  header.version = kStoreVersion;
  header.count = (uint16_t)g_groupCount;
  memcpy(g_groupBlob, &header, sizeof(header));
  if (g_groupCount > 0) {
    memcpy(g_groupBlob + sizeof(header), g_groups,
           g_groupCount * sizeof(GroupRecord));
  }
  prefs.putBytes(
      "groups", g_groupBlob,
      sizeof(header) + g_groupCount * sizeof(GroupRecord));

  header.magic = kInvitesMagic;
  header.version = kStoreVersion;
  header.count = (uint16_t)g_invitationCount;
  memcpy(g_inviteBlob, &header, sizeof(header));
  if (g_invitationCount > 0) {
    memcpy(g_inviteBlob + sizeof(header), g_invitations,
           g_invitationCount * sizeof(GroupInvitationRecord));
  }
  prefs.putBytes(
      "invites", g_inviteBlob,
      sizeof(header) + g_invitationCount * sizeof(GroupInvitationRecord));
  prefs.end();
}

void loadLocked() {
  g_groupCount = 0;
  g_invitationCount = 0;

  Preferences prefs;
  if (!prefs.begin(kNamespace, true)) {
    return;
  }

  const size_t groupBytes =
      prefs.getBytes("groups", g_groupBlob, sizeof(g_groupBlob));
  if (groupBytes >= sizeof(StoreHeader)) {
    StoreHeader header;
    memcpy(&header, g_groupBlob, sizeof(header));
    if (header.magic == kGroupsMagic && header.version == kStoreVersion &&
        header.count <= LM_GROUP_MAX) {
      const size_t expected =
          sizeof(header) + (size_t)header.count * sizeof(GroupRecord);
      if (groupBytes >= expected) {
        memcpy(g_groups, g_groupBlob + sizeof(header),
               (size_t)header.count * sizeof(GroupRecord));
        g_groupCount = header.count;
      }
    }
  }

  const size_t inviteBytes =
      prefs.getBytes("invites", g_inviteBlob, sizeof(g_inviteBlob));
  if (inviteBytes >= sizeof(StoreHeader)) {
    StoreHeader header;
    memcpy(&header, g_inviteBlob, sizeof(header));
    if (header.magic == kInvitesMagic && header.version == kStoreVersion &&
        header.count <= LM_GROUP_INVITE_MAX) {
      const size_t expected =
          sizeof(header) +
          (size_t)header.count * sizeof(GroupInvitationRecord);
      if (inviteBytes >= expected) {
        memcpy(g_invitations, g_inviteBlob + sizeof(header),
               (size_t)header.count * sizeof(GroupInvitationRecord));
        g_invitationCount = header.count;
      }
    }
  }

  prefs.end();
}

} // namespace

void groupStoreBegin() {
  if (g_mutex == nullptr) {
    g_mutex = xSemaphoreCreateMutex();
  }
  for (size_t i = 0; i < LM_GROUP_MAX; i++) {
    clearGroup(g_groups[i]);
  }
  for (size_t i = 0; i < LM_GROUP_INVITE_MAX; i++) {
    clearInvitation(g_invitations[i]);
  }
  lock();
  loadLocked();
  unlock();
  Serial.printf("[groups] cache groups=%u invites=%u\n",
                (unsigned)g_groupCount, (unsigned)g_invitationCount);
}

void groupStoreClear() {
  lock();
  for (size_t i = 0; i < LM_GROUP_MAX; i++) {
    clearGroup(g_groups[i]);
  }
  for (size_t i = 0; i < LM_GROUP_INVITE_MAX; i++) {
    clearInvitation(g_invitations[i]);
  }
  g_groupCount = 0;
  g_invitationCount = 0;
  persistLocked();
  unlock();
}

bool groupStoreReplace(const GroupRecord *groups, size_t groupCount,
                       const GroupInvitationRecord *invitations,
                       size_t invitationCount) {
  if (groupCount > LM_GROUP_MAX || invitationCount > LM_GROUP_INVITE_MAX ||
      (groupCount > 0 && groups == nullptr) ||
      (invitationCount > 0 && invitations == nullptr)) {
    return false;
  }

  lock();
  for (size_t i = 0; i < LM_GROUP_MAX; i++) {
    clearGroup(g_groups[i]);
  }
  for (size_t i = 0; i < LM_GROUP_INVITE_MAX; i++) {
    clearInvitation(g_invitations[i]);
  }
  if (groupCount > 0) {
    memcpy(g_groups, groups, groupCount * sizeof(GroupRecord));
  }
  if (invitationCount > 0) {
    memcpy(g_invitations, invitations,
           invitationCount * sizeof(GroupInvitationRecord));
  }
  g_groupCount = groupCount;
  g_invitationCount = invitationCount;
  persistLocked();
  unlock();

  Serial.printf("[groups] cache updated groups=%u invites=%u\n",
                (unsigned)groupCount, (unsigned)invitationCount);
  return true;
}

size_t groupStoreCount() {
  lock();
  const size_t count = g_groupCount;
  unlock();
  return count;
}

size_t groupStoreInvitationCount() {
  lock();
  const size_t count = g_invitationCount;
  unlock();
  return count;
}

bool groupStoreCopyGroup(size_t index, GroupRecord &out) {
  lock();
  if (index >= g_groupCount) {
    unlock();
    return false;
  }
  out = g_groups[index];
  unlock();
  return true;
}

bool groupStoreCopyInvitation(size_t index, GroupInvitationRecord &out) {
  lock();
  if (index >= g_invitationCount) {
    unlock();
    return false;
  }
  out = g_invitations[index];
  unlock();
  return true;
}

#else

void groupStoreBegin() {}
void groupStoreClear() {}
bool groupStoreReplace(const GroupRecord *, size_t,
                       const GroupInvitationRecord *, size_t) {
  return false;
}
size_t groupStoreCount() { return 0; }
size_t groupStoreInvitationCount() { return 0; }
bool groupStoreCopyGroup(size_t, GroupRecord &) { return false; }
bool groupStoreCopyInvitation(size_t, GroupInvitationRecord &) { return false; }

#endif
