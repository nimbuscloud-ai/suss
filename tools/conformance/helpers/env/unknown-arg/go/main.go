package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Println(Region())
	fmt.Println(DynamicSetting(os.Args[1]))
}
