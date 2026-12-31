package realtime

import (
	"sync"

	"github.com/gorilla/websocket"
)

// Member is one connection in a relay room.
type Member struct {
	Conn      *Conn
	ConnID    string
	SessionID string
	Role      string
	DeviceID  string
}

// JoinResult reports the joining member and peers already in the room.
type JoinResult struct {
	Member Member
	Peers  []Member
}

// Hub is the shared room registry and directed fan-out skeleton for the
// ciphertext relays. Room keys are owned by each relay (computer ID).
type Hub struct {
	mu    sync.Mutex
	rooms map[string]map[*Conn]Member
}

func NewHub() *Hub {
	return &Hub{rooms: make(map[string]map[*Conn]Member)}
}

// JoinDevice adds a connection to a room and returns peers present before it.
func (h *Hub) JoinDevice(
	room string,
	conn *Conn,
	sessionID, role, deviceID, connID string,
) JoinResult {
	h.mu.Lock()
	defer h.mu.Unlock()
	members := h.rooms[room]
	if members == nil {
		members = make(map[*Conn]Member)
		h.rooms[room] = members
	}
	member := Member{
		Conn:      conn,
		ConnID:    connID,
		SessionID: sessionID,
		Role:      role,
		DeviceID:  deviceID,
	}
	peers := make([]Member, 0, len(members))
	for _, existing := range members {
		peers = append(peers, existing)
	}
	members[conn] = member
	return JoinResult{Member: member, Peers: peers}
}

// Leave removes a connection and returns the removed member, remaining peers
// and the remaining member count per role.
func (h *Hub) Leave(room string, conn *Conn) (Member, []Member, map[string]int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	members := h.rooms[room]
	if members == nil {
		return Member{}, nil, map[string]int{}
	}
	removed, ok := members[conn]
	if !ok {
		return Member{}, membersSnapshot(members), roleCounts(members)
	}
	delete(members, conn)
	remaining := membersSnapshot(members)
	counts := roleCounts(members)
	if len(members) == 0 {
		delete(h.rooms, room)
	}
	return removed, remaining, counts
}

// Members returns a snapshot of the room's members.
func (h *Hub) Members(room string) []Member {
	h.mu.Lock()
	defer h.mu.Unlock()
	return membersSnapshot(h.rooms[room])
}

// Member returns the member with the given connection ID.
func (h *Hub) Member(room, connID string) (Member, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, member := range h.rooms[room] {
		if member.ConnID == connID {
			return member, true
		}
	}
	return Member{}, false
}

// SendTo enqueues a binary payload to one connection ID. Sends happen outside
// the lock; slow consumers are closed by Conn.Send.
func (h *Hub) SendTo(room, connID string, payload []byte) bool {
	member, ok := h.Member(room, connID)
	if !ok {
		return false
	}
	return member.Conn.Send(websocket.BinaryMessage, payload)
}

// SendToRole enqueues a binary payload to every member with the given role.
func (h *Hub) SendToRole(room, role string, payload []byte) int {
	h.mu.Lock()
	members := make([]Member, 0, len(h.rooms[room]))
	for _, member := range h.rooms[room] {
		if member.Role == role {
			members = append(members, member)
		}
	}
	h.mu.Unlock()
	sent := 0
	for _, member := range members {
		if member.Conn.Send(websocket.BinaryMessage, payload) {
			sent++
		}
	}
	return sent
}

// CloseSessions closes every connection whose session ID is in the set.
func (h *Hub) CloseSessions(sessionIDs []string) int {
	if len(sessionIDs) == 0 {
		return 0
	}
	targets := make(map[string]struct{}, len(sessionIDs))
	for _, sessionID := range sessionIDs {
		targets[sessionID] = struct{}{}
	}
	h.mu.Lock()
	connections := make([]*Conn, 0)
	for _, members := range h.rooms {
		for _, member := range members {
			if _, ok := targets[member.SessionID]; ok {
				connections = append(connections, member.Conn)
			}
		}
	}
	h.mu.Unlock()
	for _, conn := range connections {
		_ = conn.Close()
	}
	return len(connections)
}

// CloseDevice closes every connection in the room belonging to a paired device.
func (h *Hub) CloseDevice(room, deviceID string) int {
	if deviceID == "" {
		return 0
	}
	h.mu.Lock()
	connections := make([]*Conn, 0)
	for _, member := range h.rooms[room] {
		if member.DeviceID == deviceID {
			connections = append(connections, member.Conn)
		}
	}
	h.mu.Unlock()
	for _, conn := range connections {
		_ = conn.Close()
	}
	return len(connections)
}

// Len reports the number of members in a room.
func (h *Hub) Len(room string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.rooms[room])
}

func membersSnapshot(members map[*Conn]Member) []Member {
	if len(members) == 0 {
		return nil
	}
	snapshot := make([]Member, 0, len(members))
	for _, member := range members {
		snapshot = append(snapshot, member)
	}
	return snapshot
}

func roleCounts(members map[*Conn]Member) map[string]int {
	counts := make(map[string]int)
	for _, member := range members {
		counts[member.Role]++
	}
	return counts
}
