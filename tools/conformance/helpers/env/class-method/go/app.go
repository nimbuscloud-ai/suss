package main

var config = envConfig{}

func Region() string {
	return config.setting("REGION")
}

func Bucket() string {
	return config.setting("BUCKET")
}
