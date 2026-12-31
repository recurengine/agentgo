package realtime

import "testing"

func TestHubJoinLeaveCounts(t *testing.T) {
	hub := NewHub()
	first := &Conn{}
	second := &Conn{}
	third := &Conn{}
	firstJoin := hub.JoinDevice("room", first, "s1", "computer", "", "c1")
	if firstJoin.Member.ConnID != "c1" || len(firstJoin.Peers) != 0 {
		t.Fatalf("first join = %#v, want conn c1 and no peers", firstJoin)
	}
	secondJoin := hub.JoinDevice("room", second, "s2", "mobile", "phone-1", "c2")
	if len(secondJoin.Peers) != 1 || secondJoin.Peers[0].ConnID != "c1" {
		t.Fatalf("second join peers = %#v, want c1", secondJoin.Peers)
	}
	hub.JoinDevice("room", third, "s1", "computer", "", "c3")
	if got := hub.Len("room"); got != 3 {
		t.Fatalf("Len = %d, want 3", got)
	}
	if member, ok := hub.Member("room", "c2"); !ok || member.Role != "mobile" {
		t.Fatalf("Member c2 = %#v %v, want mobile", member, ok)
	}
	removed, remaining, counts := hub.Leave("room", third)
	if removed.ConnID != "c3" {
		t.Fatalf("removed = %#v, want c3", removed)
	}
	if counts["computer"] != 1 || counts["mobile"] != 1 {
		t.Fatalf("counts = %v, want 1 computer and 1 mobile", counts)
	}
	if len(remaining) != 2 {
		t.Fatalf("remaining = %#v, want 2 peers", remaining)
	}
	hub.Leave("room", first)
	hub.Leave("room", second)
	if got := hub.Len("room"); got != 0 {
		t.Fatalf("Len after leave = %d, want 0", got)
	}
	_, remaining, counts = hub.Leave("missing", first)
	if len(remaining) != 0 || len(counts) != 0 {
		t.Fatalf("Leave missing room = %#v %v, want empty", remaining, counts)
	}
}

func TestHubMembersSnapshot(t *testing.T) {
	hub := NewHub()
	conn := &Conn{}
	hub.JoinDevice("room", conn, "s1", "computer", "", "c1")
	members := hub.Members("room")
	if len(members) != 1 || members[0].ConnID != "c1" {
		t.Fatalf("Members = %#v, want c1", members)
	}
	if _, ok := hub.Member("room", "missing"); ok {
		t.Fatal("missing conn must not resolve")
	}
}
