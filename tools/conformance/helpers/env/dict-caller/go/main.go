package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Println(Region())
	fmt.Println(Bucket(os.Args[1]))
}
