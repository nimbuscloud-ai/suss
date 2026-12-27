package main

import "example.com/app/internal/helper"

func Region() string {
	return helper.Setting("REGION")
}

func Bucket() string {
	return helper.Setting("BUCKET")
}
