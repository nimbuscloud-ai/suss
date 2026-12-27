package main

import "os"

func rawSetting(name, fallback string) string {
	if value, ok := os.LookupEnv(name); ok {
		return value
	}
	return fallback
}

func appSetting(key string) string {
	return rawSetting("APP_"+key, "")
}

func Region() string {
	return appSetting("REGION")
}

func Bucket() string {
	return appSetting("BUCKET")
}
