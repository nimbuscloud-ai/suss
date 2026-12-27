package main

import (
	"os"
	"strings"
)

func setting(parts ...string) string {
	return os.Getenv(strings.Join(parts, "_"))
}

func Region() string {
	return setting("REGION")
}

func Bucket() string {
	args := []string{"BUCKET"}
	return setting(args...)
}
