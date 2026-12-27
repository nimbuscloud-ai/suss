package app

import "os"

func Setting(name string) string {
	return os.Getenv(name)
}

func Region() string {
	return Setting("REGION")
}
