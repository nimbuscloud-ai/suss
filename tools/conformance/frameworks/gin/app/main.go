package main

import (
	"log"
	"net/http"
	"os"

	"github.com/gin-gonic/gin"
)

func routes(shop *orders) *gin.Engine {
	r := gin.New()
	r.Use(timed())
	r.GET("/orders", shop.list)
	r.GET("/orders/:id", shop.show)
	r.POST("/orders", shop.create)
	r.PUT("/orders/:id", shop.replace)
	r.DELETE("/orders/:id", shop.remove)
	r.Handle("PATCH", "/orders/:id", shop.rename)

	r.Any("/any", ok)
	r.Match([]string{"GET", "POST"}, "/either", ok)
	r.GET("/literal", func(c *gin.Context) { c.String(203, "ok") })
	r.GET("/factory", respondsWith(http.StatusTeapot))
	r.GET("/standard", gin.WrapF(standard))
	r.GET("/handler", gin.WrapH(health{}))

	r.GET("/no-return", noReturn)
	r.GET("/abort-no-return", abortNoReturn)
	r.GET("/abort-with-error", abortWithError)
	r.GET("/status-then-json", statusThenJSON)
	r.GET("/status-then-encode", statusThenEncode)
	r.GET("/writer", writer)
	r.GET("/only-status", onlyStatus)
	r.GET("/nothing", nothing)
	r.GET("/redirect", redirect)
	r.GET("/deferred", deferred)
	r.StaticFile("/manifest", "go.mod")

	open := r.Group("/open")
	r.GET("/before-use", ok)
	r.Use(needsKey)
	r.GET("/after-use", ok)
	open.GET("/orders", ok)

	admin := r.Group("/admin", needsRole("admin"))
	{
		admin.GET("/users", ok)
		reports := admin.Group("/reports")
		reports.GET("", ok)
		reports.GET("/:id", shop.show)
	}
	addHooks(r.Group("/hooks"))
	return r
}

func addHooks(group *gin.RouterGroup) {
	group.POST("/paid", onlyStatus).POST("/refunded", ok)
}

func main() {
	gin.SetMode(gin.ReleaseMode)
	shop := &orders{byID: map[string]string{"1": "a lamp"}}
	log.Fatal(routes(shop).Run("127.0.0.1:" + os.Getenv("PORT")))
}
