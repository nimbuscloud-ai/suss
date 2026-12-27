package main

import "os"

type envConfig struct {
	prefix string
}

func newEnvConfig(prefix string) *envConfig {
	return &envConfig{prefix: prefix}
}

func (c *envConfig) setting(key string) string {
	return os.Getenv(c.prefix + key)
}

var config = newEnvConfig("APP_")

func Region() string {
	return config.setting("REGION")
}

func Bucket() string {
	return config.setting("BUCKET")
}
