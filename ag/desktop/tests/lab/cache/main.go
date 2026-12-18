package main

import (
	"github.com/alicebob/miniredis/v2"
	"os"
	"time"
)

func main() {
	if len(os.Getenv("REDIS_PASSWORD")) != 64 {
		panic("a private fixture is required")
	}
	s := miniredis.NewMiniRedis()
	s.RequireAuth(os.Getenv("REDIS_PASSWORD"))
	if err := s.StartAddr("127.0.0.1:" + os.Getenv("REDIS_PORT")); err != nil {
		panic(err)
	}
	for range time.Tick(time.Second) {
		s.FastForward(time.Second)
	}
}
