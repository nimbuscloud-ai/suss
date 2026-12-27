package main

import "os"

func Region(ready bool) string {
	var name string
	if ready {
		name = "REGION"
	}
	if name != "" {
		return os.Getenv(name)
	}
	return ""
}
