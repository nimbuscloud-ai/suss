package main

import "os"

const (
	primaryURL = "PRIMARY_URL"
	replicaURL = "REPLICA_URL"
)

func setting(name string) string {
	return os.Getenv(name)
}

func LoadSetting(isPrimary bool) string {
	name := replicaURL
	if isPrimary {
		name = primaryURL
	}
	return setting(name)
}
