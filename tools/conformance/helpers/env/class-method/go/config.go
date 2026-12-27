package main

import (
	"log"
	"os"
)

type envConfig struct{}

func (envConfig) setting(name string) string {
	value, ok := os.LookupEnv(name)
	if !ok {
		log.Fatalf("%s is missing", name)
	}
	return value
}
